const assert = require('assert');
const Q = require('q');
const express = require('express');
const fetch = require('node-fetch');
const db = require('../db/mongo');
const dal = require('../dal/dal');
const bll = require('../bll/bll');
const responder = require('../lib/responder');

const USER_OID = '0000000000000000000000ad';
const APP_OID = '000000000000000000000001';
const originalDbCall = db.call;

function listReq(overrides) {
    return {
        body: Object.assign({
            header: { userId: USER_OID },
            email: 'clayton@bitid.co.za',
            limit: 1
        }, overrides)
    };
}

function invokeBllList(req) {
    return new Promise(resolve => {
        global.__responder = {
            success(_req, _res, result) {
                resolve({ kind: 'success', result });
            },
            error(_req, _res, err) {
                resolve({ kind: 'error', err });
            }
        };
        new bll.module().users.list(req, {});
    });
}

describe('dalUsers.list missing client app', function () {
    before(function () {
        global.__settings = global.__settings || {};
        global.__settings.client = Object.assign({}, global.__settings.client, { appId: APP_OID });
    });

    afterEach(function () {
        db.call = originalDbCall;
    });

    it('rejects 403 when the app aggregate is empty', function () {
        let calls = 0;
        db.call = (args) => {
            calls += 1;
            assert.strictEqual(args.collection, 'tblApps');
            assert.strictEqual(args.operation, 'aggregate');
            assert.strictEqual(args.allowNoRecordsFound, true);
            return Q.resolve([]);
        };

        return new dal.module().users.list({ req: listReq() }).then(() => {
            throw new Error('expected reject');
        }, err => {
            assert.strictEqual(calls, 1, 'must not query tblUsers when the app is missing');
            assert.ok(err && err.error, 'structured error');
            assert.strictEqual(err.error.code, 403);
            assert.notStrictEqual(err.error.code, 503);
            assert.match(err.error.message, /app not found or you do not have a role/i);
        });
    });

    it('rejects 403 when the app aggregate result has no role', function () {
        db.call = () => Q.resolve([{}]);

        return new dal.module().users.list({ req: listReq() }).then(() => {
            throw new Error('expected reject');
        }, err => {
            assert.strictEqual(err.error.code, 403);
            assert.match(err.error.message, /app not found or you do not have a role/i);
        });
    });

    it('does not throw on result[0].role when the lookup is empty', function () {
        db.call = () => Q.resolve([]);

        return new dal.module().users.list({ req: listReq() }).then(() => {
            throw new Error('expected reject');
        }, err => {
            assert.ok(err && err.error);
            assert.doesNotMatch(String(err.error.message || ''), /Cannot read propert/i);
            assert.notStrictEqual(err.error.message, 'error in dalUsers.list');
        });
    });

    it('keeps restricted projection for role < 4', function () {
        const users = [{ _id: USER_OID, email: 'clayton@bitid.co.za', name: { first: 'C' } }];
        const calls = [];
        db.call = (args) => {
            calls.push(args);
            if (args.collection === 'tblApps') {
                return Q.resolve([{ _id: APP_OID, role: 2 }]);
            }
            return Q.resolve(users);
        };

        return new dal.module().users.list({
            req: listReq({
                filter: ['email', 'username', 'number']
            })
        }).then(args => {
            const findCall = calls.find(c => c.collection === 'tblUsers');
            assert.ok(findCall);
            assert.deepStrictEqual(findCall.filter, {
                _id: 1,
                name: 1,
                email: 1,
                picture: 1
            });
            assert.strictEqual(findCall.params.email, 'clayton@bitid.co.za');
            assert.strictEqual(findCall.limit, 1);
            assert.deepStrictEqual(args.result, users);
        });
    });

    it('keeps caller filter for role >= 4', function () {
        const users = [{ _id: USER_OID, email: 'clayton@bitid.co.za' }];
        const calls = [];
        db.call = (args) => {
            calls.push(args);
            if (args.collection === 'tblApps') {
                return Q.resolve([{ _id: APP_OID, role: 5 }]);
            }
            return Q.resolve(users);
        };

        return new dal.module().users.list({
            req: listReq({
                filter: ['email', 'userId', 'username']
            })
        }).then(args => {
            const findCall = calls.find(c => c.collection === 'tblUsers');
            assert.ok(findCall);
            assert.deepStrictEqual(findCall.filter, {
                _id: 1,
                email: 1,
                username: 1
            });
            assert.deepStrictEqual(args.result, users);
        });
    });

    it('still wraps a broken users find without turning it into 403', function () {
        db.call = (args) => {
            if (args.collection === 'tblApps') {
                return Q.resolve([{ _id: APP_OID, role: 5 }]);
            }
            return Q.reject({ code: 72, message: 'find error' });
        };

        return new dal.module().users.list({ req: listReq() }).then(() => {
            throw new Error('expected reject');
        }, err => {
            assert.ok(err && err.error);
            assert.strictEqual(err.error.message, 'error in dalUsers.list');
            assert.notStrictEqual(err.error.code, 403);
        });
    });
});

describe('dal role lookup guards (empty result[0])', function () {
    afterEach(function () {
        db.call = originalDbCall;
    });

    it('dalApps.unsubscribe rejects 403 instead of throwing', function () {
        db.call = () => Q.resolve([]);

        return new dal.module().apps.unsubscribe({
            req: {
                body: {
                    header: { userId: USER_OID },
                    appId: APP_OID,
                    id: USER_OID,
                    type: 'user'
                }
            }
        }).then(() => {
            throw new Error('expected reject');
        }, err => {
            assert.ok(err && err.error);
            assert.strictEqual(err.error.code, 403);
            assert.doesNotMatch(String(err.error.message || err.message || ''), /Cannot read propert/i);
        });
    });
});

describe('BLL /users/list missing app', function () {
    const originalDalModule = dal.module;

    afterEach(function () {
        dal.module = originalDalModule;
    });

    it('forwards 403 to responder.error', async function () {
        dal.module = function () {
            return {
                users: {
                    list() {
                        return Q.reject({
                            error: {
                                code: 403,
                                message: 'App not found or you do not have a role on this app',
                                errors: [{
                                    code: 403,
                                    reason: 'App not found or you do not have a role on this app',
                                    message: 'App not found or you do not have a role on this app'
                                }]
                            }
                        });
                    }
                }
            };
        };

        const out = await invokeBllList(listReq());
        assert.strictEqual(out.kind, 'error');
        assert.strictEqual(out.err.error.code, 403);
        assert.match(out.err.error.message, /app not found or you do not have a role/i);
    });

    it('still succeeds with the user list when DAL resolves', async function () {
        const users = [{
            _id: USER_OID,
            name: { first: 'Clayton' },
            email: 'clayton@bitid.co.za'
        }];
        dal.module = function () {
            return {
                users: {
                    list() {
                        return Q.resolve({ result: users });
                    }
                }
            };
        };

        const out = await invokeBllList(listReq());
        assert.strictEqual(out.kind, 'success');
        assert.deepStrictEqual(out.result, users);
    });
});

describe('in-process HTTP /users/list (403 vs 200)', function () {
    let server;
    let port;
    const originalDal = dal.module;

    before(function (done) {
        global.__responder = new responder.module();
        const app = express();
        app.use(express.json());
        app.post('/users/list', (req, res) => {
            new bll.module().users.list(req, res);
        });
        server = app.listen(0, '127.0.0.1', () => {
            port = server.address().port;
            done();
        });
    });

    after(function (done) {
        dal.module = originalDal;
        server.close(done);
    });

    afterEach(function () {
        dal.module = originalDal;
    });

    it('missing app returns HTTP 403 JSON, not 503', async function () {
        this.timeout(2000);
        dal.module = function () {
            return {
                users: {
                    list() {
                        return Q.reject({
                            error: {
                                code: 403,
                                message: 'App not found or you do not have a role on this app',
                                errors: [{
                                    code: 403,
                                    reason: 'App not found or you do not have a role on this app',
                                    message: 'App not found or you do not have a role on this app'
                                }]
                            }
                        });
                    }
                }
            };
        };

        const response = await fetch('http://127.0.0.1:' + port + '/users/list', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                header: { userId: USER_OID },
                email: 'clayton@bitid.co.za',
                limit: 1
            }),
            timeout: 1500
        });
        const body = await response.json();

        assert.strictEqual(response.status, 403);
        assert.ok(!response.ok);
        assert.strictEqual(body.code, 403);
        assert.match(body.message, /app not found or you do not have a role/i);
        assert.notStrictEqual(response.status, 503);
    });

    it('happy path still returns HTTP 200 and the user array shape', async function () {
        this.timeout(2000);
        dal.module = function () {
            return {
                users: {
                    list() {
                        return Q.resolve({
                            result: [{
                                _id: USER_OID,
                                name: { first: 'Clayton', last: 'Bit' },
                                email: 'clayton@bitid.co.za',
                                picture: null
                            }]
                        });
                    }
                }
            };
        };

        const response = await fetch('http://127.0.0.1:' + port + '/users/list', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                header: { userId: USER_OID },
                email: 'clayton@bitid.co.za',
                limit: 1
            }),
            timeout: 1500
        });
        const body = await response.json();

        assert.strictEqual(response.status, 200);
        assert.ok(Array.isArray(body));
        assert.strictEqual(body.length, 1);
        assert.strictEqual(body[0].email, 'clayton@bitid.co.za');
        assert.strictEqual(body[0].userId, USER_OID);
        assert.strictEqual(typeof body.errors, 'undefined');
    });
});
