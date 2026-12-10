#!/usr/bin/env node
/**
 * Start this repo's auth process with optional port / client appId overrides.
 * Used by test/e2e/users-list-missing-app.js so the real env-3 app record is
 * never deleted. Mutates the cached config.json before index.js loads it.
 *
 * Env:
 *   AUTH_PORT            listen port (default: config.default.port)
 *   AUTH_CLIENT_APP_ID   __settings.client.appId (default: unchanged)
 */
'use strict';

const config = require('../../config.json');

if (process.env.AUTH_PORT) {
    config.default.port = parseInt(process.env.AUTH_PORT, 10);
}

if (process.env.AUTH_CLIENT_APP_ID) {
    config.default.client.appId = process.env.AUTH_CLIENT_APP_ID;
}

require('../../index.js');
