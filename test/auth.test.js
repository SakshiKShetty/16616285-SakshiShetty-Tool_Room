import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { PERMISSIONS } from '../src/auth/rbac.js';
import { verifyAuditChain } from '../src/db/audit.js';
import { openDatabase } from '../src/db/connection.js';
import { startServer } from '../src/server.js';

const ACCOUNTS = Object.freeze([
  { username: 'lakshmi', name: 'Lakshmi', pin: '1111', role: 'keeper' },
  { username: 'ramesh', name: 'Ramesh', pin: '3333', role: 'supervisor' },
  { username: 'devraj', name: 'Devraj', pin: '4444', role: 'quality' },
]);

function makeLogger() {
  const lines = [];
  return {
    lines,
    log: (...args) => lines.push(args.join(' ')),
    error: (...args) => lines.push(`ERROR ${args.join(' ')}`),
  };
}

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolroom-auth-'));
  return {
    dir,
    env: {
      PORT: '0',
      HOST: '127.0.0.1',
      TOOLROOM_DB: path.join(dir, 'toolroom.db'),
      TOOLROOM_NOW: '2026-11-10T09:00:00+05:30',
    },
  };
}

async function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function cookiePair(response) {
  const setCookies = response.headers.getSetCookie();
  assert.equal(setCookies.length, 1, 'one Set-Cookie header expected');
  const [pair] = setCookies[0].split(';');
  return { pair, raw: setCookies[0] };
}

async function login(baseUrl, account) {
  const response = await postJson(`${baseUrl}/api/auth/login`, {
    username: account.username,
    pin: account.pin,
  });
  return response;
}

test('all three staff accounts log in, persist across refresh, and log out', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;
  const loginCookies = [];

  try {
    for (const account of ACCOUNTS) {
      const response = await login(base, account);
      assert.equal(response.status, 200, `${account.username} login`);
      const { pair, raw } = cookiePair(response);
      loginCookies.push({ account, pair });

      // Cookie hardening and persistence attributes.
      assert.match(raw, /^toolroom_session=[A-Za-z0-9_-]{40,}/);
      assert.match(raw, /; Path=\//);
      assert.match(raw, /; HttpOnly/);
      assert.match(raw, /; SameSite=Strict/);
      assert.match(raw, /; Max-Age=43200/);
      assert.doesNotMatch(raw, /; Secure/i, 'LAN app is plain HTTP; Secure would drop the cookie');

      const body = await response.json();
      assert.equal(body.user.username, account.username);
      assert.equal(body.user.displayName, account.name);
      assert.equal(body.user.role, account.role);
      assert.equal(body.user.pin_hash, undefined);
      assert.equal(body.user.pin, undefined);
      assert.equal(JSON.stringify(body).includes(account.pin), false, 'PIN must not be echoed');
      assert.equal(JSON.stringify(body).includes(pair.split('=')[1]), false, 'raw session token must not be in JSON');
      assert.ok(Array.isArray(body.user.permissions));
      assert.ok(body.user.permissions.includes(PERMISSIONS.VIEW_OPERATIONS));
      assert.equal(
        body.user.permissions.includes(PERMISSIONS.OVERRIDE_EXPIRY),
        false,
        'no role may override expiry',
      );

      // Simulate a page refresh: the browser sends only the persisted cookie.
      const refreshed = await fetch(`${base}/api/auth/me`, { headers: { Cookie: pair } });
      assert.equal(refreshed.status, 200);
      assert.match(refreshed.headers.getSetCookie()[0], /^toolroom_session=/);
      const refreshedBody = await refreshed.json();
      assert.deepEqual(refreshedBody.user, body.user);
      assert.equal(refreshedBody.session.expiresAt, '2026-11-10T21:00:00.000+05:30');

      // Role is read from the DB session, not from client-controlled headers.
      const spoofed = await fetch(`${base}/api/auth/me`, {
        headers: { Cookie: pair, 'X-Role': 'quality', 'X-User': 'devraj' },
      });
      assert.equal(spoofed.status, 200);
      assert.equal((await spoofed.json()).user.role, account.role);
    }

    // All three sessions coexist and are stored hashed, never as raw cookie tokens.
    const db = instance.runtime.db;
    const sessions = db.prepare('SELECT token_hash, user_id, expires_at_ms FROM sessions ORDER BY user_id').all();
    assert.equal(sessions.length, 3);
    for (const row of sessions) {
      assert.match(row.token_hash, /^[0-9a-f]{64}$/);
      for (const { pair } of loginCookies) {
        const rawToken = pair.split('=')[1];
        assert.notEqual(row.token_hash, rawToken);
      }
    }

    // Logout each account and prove the old cookie no longer works.
    for (const { account, pair } of loginCookies) {
      const logout = await fetch(`${base}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: pair },
      });
      assert.equal(logout.status, 200);
      assert.deepEqual(await logout.json(), { ok: true });
      assert.equal(logout.headers.getSetCookie().length, 1);
      assert.match(
        logout.headers.getSetCookie()[0],
        /^toolroom_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0$/,
      );

      const afterLogout = await fetch(`${base}/api/auth/me`, { headers: { Cookie: pair } });
      assert.equal(afterLogout.status, 401, `${account.username} session revoked`);
      assert.deepEqual(await afterLogout.json(), {
        error: 'unauthenticated',
        message: 'Staff login required.',
      });
    }

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    const audit = db
      .prepare("SELECT action, actor_label FROM audit_events WHERE action LIKE 'STAFF_%' ORDER BY id")
      .all();
    assert.equal(audit.filter((event) => event.action === 'STAFF_LOGIN').length, 3);
    assert.equal(audit.filter((event) => event.action === 'STAFF_LOGOUT').length, 3);
    assert.equal(verifyAuditChain(db).ok, true);

    // Logout with no/old cookie is idempotent and still clears the cookie.
    const anonymousLogout = await fetch(`${base}/api/auth/logout`, { method: 'POST' });
    assert.equal(anonymousLogout.status, 200);
    assert.match(anonymousLogout.headers.getSetCookie()[0], /Max-Age=0$/);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('login rejects bad credentials, malformed requests and leaves no session', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const cases = [
      { body: { username: 'lakshmi', pin: '0000' }, status: 401 },
      { body: { username: 'ramesh', pin: '1111' }, status: 401 },
      { body: { username: 'devraj', pin: '9999' }, status: 401 },
      { body: { username: 'nobody', pin: '1111' }, status: 401 },
      { body: { username: 'lakshmi', pin: '1111 ' }, status: 401 },
      { body: { username: 'lakshmi', pin: 1111 }, status: 400 },
      { body: { username: '   ', pin: '1111' }, status: 400 },
      { body: { username: 'lakshmi' }, status: 400 },
      { body: ['lakshmi', '1111'], status: 400 },
    ];

    for (const entry of cases) {
      const response = await postJson(`${base}/api/auth/login`, entry.body);
      assert.equal(response.status, entry.status, JSON.stringify(entry.body));
      assert.equal(response.headers.getSetCookie().length, 0);
      const body = await response.json();
      assert.equal(body.error, entry.status === 401 ? 'invalid_credentials' : 'invalid_request');
      if (entry.status === 401) {
        assert.equal(body.message, 'Invalid username or PIN.');
      }
    }

    // Wrong media type / malformed JSON / oversized body.
    const wrongType = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"username":"lakshmi","pin":"1111"}',
    });
    assert.equal(wrongType.status, 415);
    assert.equal((await wrongType.json()).error, 'unsupported_media_type');

    const malformed = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"username":',
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error, 'invalid_json');

    const oversized = await postJson(`${base}/api/auth/login`, {
      username: 'lakshmi',
      pin: '1'.repeat(5000),
    });
    assert.equal(oversized.status, 413);

    // Cross-origin browser POST is rejected before credential checking.
    const crossOrigin = await postJson(
      `${base}/api/auth/login`,
      { username: 'lakshmi', pin: '1111' },
      { Origin: 'http://evil.example' },
    );
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error, 'forbidden_origin');

    // Uppercase username still resolves through the NOCASE column.
    const upper = await postJson(`${base}/api/auth/login`, { username: 'LAKSHMI', pin: '1111' });
    assert.equal(upper.status, 200);
    assert.equal((await upper.json()).user.username, 'lakshmi');

    // A tampered cookie is rejected.
    const tampered = await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: 'toolroom_session=not-a-real-token-that-is-long-enough-to-pass-length-check-123456' },
    });
    assert.equal(tampered.status, 401);

    // Missing cookie and wrong methods.
    assert.equal((await fetch(`${base}/api/auth/me`)).status, 401);
    const wrongMethod = await fetch(`${base}/api/auth/login`);
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'POST');

    const db = instance.runtime.db;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1, 'only the uppercase login session');
    const failedAudit = db
      .prepare("SELECT payload_json FROM audit_events WHERE action = 'STAFF_LOGIN_FAILED'")
      .all();
    assert.equal(failedAudit.length, 5, 'one audit event per invalid-credential attempt');
    for (const event of failedAudit) {
      assert.equal(event.payload_json.includes('1111'), false, 'failed-login audit must never store the PIN');
      assert.equal(event.payload_json.includes('0000'), false);
    }
    assert.equal(verifyAuditChain(db).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions expire after the idle window and survive a server restart', async () => {
  const { dir, env } = tempEnv();
  const first = await startServer({ env, logger: makeLogger() });
  let pair;

  try {
    const response = await login(first.url, ACCOUNTS[0]);
    assert.equal(response.status, 200);
    pair = cookiePair(response).pair;
  } finally {
    await first.close();
  }

  // Restart with the same DB inside the 12-hour window: session still valid.
  const second = await startServer({
    env: { ...env, TOOLROOM_NOW: '2026-11-10T20:00:00+05:30' },
    logger: makeLogger(),
  });
  try {
    const stillValid = await fetch(`${second.url}/api/auth/me`, { headers: { Cookie: pair } });
    assert.equal(stillValid.status, 200);
    assert.equal((await stillValid.json()).user.username, 'lakshmi');
  } finally {
    await second.close();
  }

  // Restart after the extended idle window (last activity 20:00 + 12h = next day 08:00): expired.
  const third = await startServer({
    env: { ...env, TOOLROOM_NOW: '2026-11-11T08:00:01+05:30' },
    logger: makeLogger(),
  });
  try {
    const expired = await fetch(`${third.url}/api/auth/me`, { headers: { Cookie: pair } });
    assert.equal(expired.status, 401);
    const db = openDatabase(env.TOOLROOM_DB);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    } finally {
      db.close();
    }
  } finally {
    await third.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server-side role guards enforce keeper, supervisor and quality restrictions', async () => {
  const { dir, env } = tempEnv();
  const extraRoutes = [
    { method: 'GET', path: '/api/test/window', permission: PERMISSIONS.WINDOW_OPERATE, handler: ({ auth }) => ({ status: 200, body: { allowed: 'window', user: auth.user.username } }) },
    { method: 'GET', path: '/api/test/calibration-send', permission: PERMISSIONS.CALIBRATION_SEND, handler: ({ auth }) => ({ status: 200, body: { allowed: 'calibration-send', user: auth.user.username } }) },
    { method: 'GET', path: '/api/test/calibration-record', permission: PERMISSIONS.CALIBRATION_RECORD, handler: ({ auth }) => ({ status: 200, body: { allowed: 'calibration-record', user: auth.user.username } }) },
    { method: 'GET', path: '/api/test/override-expiry', permission: PERMISSIONS.OVERRIDE_EXPIRY, handler: () => ({ status: 200, body: { allowed: 'override' } }) },
    { method: 'GET', path: '/api/test/supervisor-only', roles: ['supervisor'], handler: ({ auth }) => ({ status: 200, body: { allowed: 'supervisor-only', user: auth.user.username } }) },
  ];
  const instance = await startServer({ env, logger: makeLogger(), extraRoutes });
  const base = instance.url;

  try {
    const protectedPaths = extraRoutes.map((route) => route.path);
    for (const routePath of protectedPaths) {
      const response = await fetch(`${base}${routePath}`);
      assert.equal(response.status, 401, `${routePath} unauthenticated`);
      assert.equal((await response.json()).error, 'unauthenticated');
    }

    const expectations = {
      keeper: {
        '/api/test/window': 200,
        '/api/test/calibration-send': 200,
        '/api/test/calibration-record': 403,
        '/api/test/override-expiry': 403,
        '/api/test/supervisor-only': 403,
      },
      supervisor: {
        '/api/test/window': 200,
        '/api/test/calibration-send': 200,
        '/api/test/calibration-record': 403,
        '/api/test/override-expiry': 403,
        '/api/test/supervisor-only': 200,
      },
      quality: {
        '/api/test/window': 403,
        '/api/test/calibration-send': 200,
        '/api/test/calibration-record': 200,
        '/api/test/override-expiry': 403,
        '/api/test/supervisor-only': 403,
      },
    };

    for (const account of ACCOUNTS) {
      const loginResponse = await login(base, account);
      assert.equal(loginResponse.status, 200);
      const { pair } = cookiePair(loginResponse);
      const expected = expectations[account.role];

      for (const routePath of protectedPaths) {
        const response = await fetch(`${base}${routePath}`, {
          headers: { Cookie: pair, 'X-Role': 'supervisor', 'X-Permissions': 'override.expiry' },
        });
        assert.equal(response.status, expected[routePath], `${account.role} ${routePath}`);
        const body = await response.json();
        if (expected[routePath] === 200) {
          assert.equal(body.user, account.username);
        } else {
          assert.equal(body.error, 'forbidden');
          assert.equal(body.message, 'Your role is not permitted to perform this action.');
        }
      }

      // After logout the same cookie is rejected on routes that previously worked.
      await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { Cookie: pair } });
      const firstAllowed = protectedPaths.find((routePath) => expected[routePath] === 200);
      const afterLogout = await fetch(`${base}${firstAllowed}`, { headers: { Cookie: pair } });
      assert.equal(afterLogout.status, 401, `${account.role} after logout`);
    }

    // Keeper/supervisor share window powers, quality has none of that route;
    // no role can override expiry. Permission lists returned by login agree.
    const keeperLogin = await login(base, ACCOUNTS[0]);
    const keeperBody = await keeperLogin.json();
    assert.deepEqual([...keeperBody.user.permissions].sort(), [
      'calibration.send',
      'view.operations',
      'window.operate',
    ]);
    const supervisorLogin = await login(base, ACCOUNTS[1]);
    assert.deepEqual([...(await supervisorLogin.json()).user.permissions].sort(), [
      'calibration.send',
      'view.operations',
      'window.operate',
    ]);
    const qualityLogin = await login(base, ACCOUNTS[2]);
    assert.deepEqual([...(await qualityLogin.json()).user.permissions].sort(), [
      'calibration.record',
      'calibration.send',
      'view.operations',
    ]);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('minimal staff UI assets are served locally with security headers', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const html = await fetch(`${base}/`);
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type'), /^text\/html; charset=utf-8$/);
    assert.match(html.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(html.headers.get('x-frame-options'), 'DENY');
    const htmlText = await html.text();
    assert.match(htmlText, /<div id="app"/);
    assert.match(htmlText, /\/js\/app\.js/);
    assert.doesNotMatch(htmlText, /https?:\/\//, 'no external assets');

    const js = await fetch(`${base}/js/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /^text\/javascript; charset=utf-8$/);
    const jsText = await js.text();
    assert.match(jsText, /\/api\/auth\/login/);
    assert.match(jsText, /\/api\/auth\/me/);
    assert.match(jsText, /\/api\/auth\/logout/);
    assert.match(jsText, /Log out/);

    const css = await fetch(`${base}/css/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css; charset=utf-8$/);

    const traversal = await fetch(`${base}/..%2fREADME.md`);
    assert.equal(traversal.status, 404);
    assert.equal((await traversal.json()).error, 'not_found');
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
