#!/usr/bin/env node
/**
 * Env-3 e2e for POST /users/list when the configured client app is missing.
 *
 * Usage:
 *   node test/e2e/users-list-missing-app.js
 *
 * Spawns this branch's auth twice against the env-3 Mongo already used by
 * AUTH_URL (default http://127.0.0.1:9000):
 *   - happy path: same client.appId as config, isolated port
 *   - missing app: AUTH_CLIENT_APP_ID pointed at a non-existent ObjectId
 *
 * Does not delete or rewrite tblApps. Credentials are never printed.
 *
 * Env:
 *   AUTH_URL, E2E_EMAIL, E2E_PASSWORD, AUTH_APP_ID, ARTIFACTS_DIR
 */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const fetch = require('node-fetch');

const AUTH_URL = (process.env.AUTH_URL || 'http://127.0.0.1:9000').replace(/\/$/, '');
const EMAIL = process.env.E2E_EMAIL || 'admin@bitid.co.za';
const PASSWORD = process.env.E2E_PASSWORD || 'OpenThings1!';
const LIST_EMAIL = process.env.E2E_LIST_EMAIL || 'clayton@bitid.co.za';
const APP_ID = process.env.AUTH_APP_ID || '000000000000000000000002';
const CLIENT_APP_ID = process.env.AUTH_CLIENT_APP_ID || '000000000000000000000001';
const MISSING_APP_ID = process.env.AUTH_MISSING_APP_ID || '000000000000000000000099';
const LIST_AS_USER_ID = process.env.E2E_LIST_AS_USER_ID || '000000000000000000000001';
const HAPPY_PORT = parseInt(process.env.AUTH_E2E_PORT || '9010', 10);
const MISSING_PORT = parseInt(process.env.AUTH_E2E_MISSING_PORT || '9011', 10);
const ARTIFACTS = process.env.ARTIFACTS_DIR || '/opt/cursor/artifacts';
const ROOT = path.resolve(__dirname, '../..');

function redact(value) {
    if (value == null) {
        return value;
    }
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map(redact);
    }
    if (typeof value === 'object') {
        const out = {};
        for (const [key, child] of Object.entries(value)) {
            if (/^(token|password|authorization|hash|salt|secret)$/i.test(key)) {
                out[key] = '[redacted]';
            } else {
                out[key] = redact(child);
            }
        }
        return out;
    }
    return value;
}

function log() {
    const parts = Array.from(arguments).map((part) => {
        if (typeof part === 'object') {
            return JSON.stringify(redact(part));
        }
        return String(part);
    });
    console.log(parts.join(' '));
}

async function jsonRequest(url, options) {
    const response = await fetch(url, Object.assign({ timeout: 8000 }, options));
    const text = await response.text();
    let body;
    try {
        body = text ? JSON.parse(text) : null;
    } catch (e) {
        body = { parseError: true, length: text.length };
    }
    return { status: response.status, ok: response.ok, body };
}

function waitForPort(port, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const attempt = () => {
            const req = http.request({
                hostname: '127.0.0.1',
                port,
                path: '/',
                method: 'GET',
                timeout: 1000
            }, () => {
                req.destroy();
                resolve();
            });
            req.on('error', () => {
                if (Date.now() > deadline) {
                    reject(new Error('auth did not listen on ' + port));
                    return;
                }
                setTimeout(attempt, 250);
            });
            req.on('timeout', () => {
                req.destroy();
                if (Date.now() > deadline) {
                    reject(new Error('auth did not listen on ' + port));
                    return;
                }
                setTimeout(attempt, 250);
            });
            req.end();
        };
        attempt();
    });
}

function spawnAuth({ port, appId, label }) {
    const child = spawn(process.execPath, [path.join(__dirname, 'spawn-auth.js')], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            AUTH_PORT: String(port),
            AUTH_CLIENT_APP_ID: appId
        }),
        stdio: ['ignore', 'pipe', 'pipe']
    });

    let output = '';
    const onData = (chunk) => {
        output += chunk.toString();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.on('exit', (code, signal) => {
        log('spawn-auth exit', { label, port, code, signal });
    });

    return {
        child,
        port,
        appId,
        label,
        output: () => output.split('\n').map((line) => {
            const trimmed = line.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                try {
                    return JSON.stringify(redact(JSON.parse(trimmed)));
                } catch (e) {
                    // keep the line and apply string redaction below
                }
            }
            return line.replace(/(password|token|secret|authorization)(["']?\s*[:=]\s*["']?)[^"'\s,]+/gi, '$1[redacted]');
        }).join('\n')
    };
}

function stopAuth(proc) {
    return new Promise((resolve) => {
        if (!proc || !proc.child || proc.child.killed) {
            resolve();
            return;
        }
        const pid = proc.child.pid;
        proc.child.once('exit', () => resolve());
        try {
            process.kill(pid, 'SIGTERM');
        } catch (e) {
            resolve();
        }
        setTimeout(() => {
            try {
                process.kill(pid, 'SIGKILL');
            } catch (e) {
                // already gone
            }
        }, 2000);
    });
}

async function authenticate() {
    const res = await jsonRequest(AUTH_URL + '/auth/authenticate', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email: EMAIL,
            password: PASSWORD,
            header: { appId: APP_ID }
        })
    });
    if (res.status !== 200) {
        throw new Error('authenticate failed: HTTP ' + res.status);
    }
    const row = Array.isArray(res.body) ? res.body[0] : res.body;
    if (!row || !row.token || !row.userId) {
        throw new Error('authenticate did not return token/userId');
    }
    return { token: row.token, userId: row.userId };
}

async function postUsers(baseUrl, pathName, token, userId, body) {
    return jsonRequest(baseUrl + pathName, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': JSON.stringify(token)
        },
        body: JSON.stringify(Object.assign({
            header: {
                appId: APP_ID,
                email: EMAIL,
                userId
            }
        }, body))
    });
}

async function main() {
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    const failures = [];
    const procs = [];

    const authn = await authenticate();
    log('authenticated against', AUTH_URL, { userId: authn.userId });

    const happy = spawnAuth({
        port: HAPPY_PORT,
        appId: CLIENT_APP_ID,
        label: 'happy'
    });
    const missing = spawnAuth({
        port: MISSING_PORT,
        appId: MISSING_APP_ID,
        label: 'missing-app'
    });
    procs.push(happy, missing);

    try {
        await waitForPort(HAPPY_PORT, 20000);
        await waitForPort(MISSING_PORT, 20000);
        log('branch auth listening', { happy: HAPPY_PORT, missingApp: MISSING_PORT });

        const getSelf = await postUsers('http://127.0.0.1:' + HAPPY_PORT, '/users/get', authn.token, authn.userId, {
            filter: ['email', 'userId']
        });
        log('users/get (branch, valid appId)', { status: getSelf.status, email: getSelf.body && getSelf.body.email ? '[present]' : getSelf.body });
        if (getSelf.status !== 200) {
            failures.push('users/get expected 200, got ' + getSelf.status);
        }

        const listOk = await postUsers('http://127.0.0.1:' + HAPPY_PORT, '/users/list', authn.token, LIST_AS_USER_ID, {
            email: LIST_EMAIL,
            limit: 1
        });
        log('users/list (branch, valid appId, caller has role)', {
            status: listOk.status,
            length: Array.isArray(listOk.body) ? listOk.body.length : undefined,
            shape: Array.isArray(listOk.body) && listOk.body[0] ? Object.keys(listOk.body[0]) : listOk.body
        });
        if (listOk.status !== 200) {
            failures.push('users/list happy path expected 200, got ' + listOk.status);
        } else if (!Array.isArray(listOk.body) || listOk.body.length < 1) {
            failures.push('users/list happy path expected a non-empty array');
        } else if (!listOk.body[0].email && !listOk.body[0].userId) {
            failures.push('users/list happy path missing email/userId on first row');
        }

        const listNoRole = await postUsers('http://127.0.0.1:' + HAPPY_PORT, '/users/list', authn.token, authn.userId, {
            email: LIST_EMAIL,
            limit: 1
        });
        log('users/list (branch, valid appId, caller has no role)', {
            status: listNoRole.status,
            body: listNoRole.body
        });
        if (listNoRole.status === 503) {
            failures.push('users/list with no role on the app returned 503; expected 403');
        } else if (listNoRole.status !== 403) {
            failures.push('users/list with no role on the app expected 403, got ' + listNoRole.status);
        }

        const listMissing = await postUsers('http://127.0.0.1:' + MISSING_PORT, '/users/list', authn.token, LIST_AS_USER_ID, {
            email: LIST_EMAIL,
            limit: 1
        });
        log('users/list (branch, missing client appId)', {
            status: listMissing.status,
            body: listMissing.body
        });
        if (listMissing.status === 503) {
            failures.push('users/list missing app returned 503; expected 403');
        } else if (listMissing.status !== 403) {
            failures.push('users/list missing app expected 403, got ' + listMissing.status);
        } else {
            const message = (listMissing.body && listMissing.body.message) || '';
            const nested = listMissing.body && listMissing.body.errors && listMissing.body.errors[0] && listMissing.body.errors[0].message;
            if (!/app not found or you do not have a role/i.test(message) && !/app not found or you do not have a role/i.test(nested || '')) {
                failures.push('users/list missing app 403 lacked a meaningful message');
            }
        }

        const getMissing = await postUsers('http://127.0.0.1:' + MISSING_PORT, '/users/get', authn.token, authn.userId, {
            filter: ['email', 'userId']
        });
        log('users/get (branch, missing client appId)', { status: getMissing.status });
        if (getMissing.status !== 200) {
            failures.push('users/get should still be 200 when the client app is missing, got ' + getMissing.status);
        }
    } finally {
        await Promise.all(procs.map(stopAuth));
        const logPath = path.join(ARTIFACTS, 'users-list-missing-app-e2e.log');
        const combined = procs.map((proc) => {
            return '===== ' + proc.label + ' port=' + proc.port + ' appId=' + proc.appId + ' =====\n' + proc.output();
        }).join('\n');
        fs.writeFileSync(logPath, combined);
        log('wrote', logPath);
    }

    if (failures.length) {
        log('FAILED', failures);
        process.exit(1);
    }
    log('PASSED');
}

main().catch((err) => {
    log('ERROR', err && err.message ? err.message : String(err));
    process.exit(1);
});
