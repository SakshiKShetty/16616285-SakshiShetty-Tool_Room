import path from 'node:path';

import {
  getSessionToken,
  serializeClearedSessionCookie,
  serializeSessionCookie,
} from './auth/cookies.js';
import { isAuthorized } from './auth/rbac.js';
import { authenticateSession, loginStaff, logoutStaff } from './auth/service.js';
import { toIstIso } from './clock.js';
import { PROJECT_ROOT } from './config.js';
import { HttpError, readJsonBody } from './http/body.js';
import { serveStatic } from './http/static.js';

const DEFAULT_PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

function sendJson(res, statusCode, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

function readHealth(db, clock) {
  const check = db.prepare('SELECT 1 AS ok').get();
  const versionRow = db.prepare('PRAGMA user_version').get();
  const seedRow = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get();

  return {
    status: 'ok',
    service: 'toolroom',
    clock: {
      mode: clock.mode,
      now: clock.nowIso(),
      today: clock.today(),
    },
    database: {
      connected: check.ok === 1,
      schemaVersion: Number(versionRow.user_version),
      seeded: Boolean(seedRow),
      seedVersion: seedRow ? seedRow.value : null,
    },
  };
}

function healthHandler({ db, clock, logger }) {
  try {
    return { status: 200, body: readHealth(db, clock) };
  } catch (error) {
    logger.error(`[toolroom] health check failed: ${error.message}`);
    return {
      status: 503,
      body: { status: 'error', service: 'toolroom', database: { connected: false } },
    };
  }
}

async function loginHandler({ req, db, clock }) {
  const body = await readJsonBody(req, { limitBytes: 4096 });
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_request', 'Send a JSON object with username and PIN.');
  }

  const { username, pin } = body;
  const trimmedUsername = typeof username === 'string' ? username.trim() : '';
  if (
    typeof username !== 'string' ||
    typeof pin !== 'string' ||
    trimmedUsername.length === 0 ||
    trimmedUsername.length > 64 ||
    pin.length === 0 ||
    pin.length > 32
  ) {
    throw new HttpError(400, 'invalid_request', 'Username and PIN are required.');
  }

  const result = loginStaff(db, clock, { username: trimmedUsername, pin });
  if (!result) {
    return {
      status: 401,
      body: { error: 'invalid_credentials', message: 'Invalid username or PIN.' },
    };
  }

  return {
    status: 200,
    body: {
      user: result.user,
      session: { expiresAt: toIstIso(new Date(result.expiresAtMs)) },
    },
    headers: { 'Set-Cookie': serializeSessionCookie(result.token) },
  };
}

function meHandler({ auth }) {
  return {
    status: 200,
    body: {
      user: auth.user,
      session: { expiresAt: toIstIso(new Date(auth.session.expiresAtMs)) },
    },
    // Sliding idle session: refresh the browser cookie along with the DB expiry.
    headers: { 'Set-Cookie': serializeSessionCookie(auth.token) },
  };
}

function logoutHandler({ req, db, clock }) {
  logoutStaff(db, clock, getSessionToken(req));
  return {
    status: 200,
    body: { ok: true },
    headers: { 'Set-Cookie': serializeClearedSessionCookie() },
  };
}

function isStateChanging(method) {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

/**
 * Basic CSRF hardening in addition to SameSite=Strict: when a browser sends an
 * Origin header on a POST, it must match the Host serving this LAN app.
 */
function hasAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' && parsed.host === req.headers.host;
}

/**
 * Build the async HTTP request handler.
 *
 * Routes are matched exactly. Routes are protected unless marked `public`;
 * protected routes resolve the staff session from the HttpOnly cookie and are
 * authorized from the database role (never from client headers/body). Extra
 * routes are an injection point for tests proving keeper/supervisor/quality
 * guards; production registers none.
 */
export function createApp({
  db,
  clock,
  logger = console,
  publicDir = DEFAULT_PUBLIC_DIR,
  extraRoutes = [],
} = {}) {
  if (!db || !clock) throw new Error('createApp requires a database and clock');

  const routes = [
    { method: 'GET', path: '/api/health', public: true, handler: healthHandler },
    { method: 'POST', path: '/api/auth/login', public: true, handler: loginHandler },
    { method: 'GET', path: '/api/auth/me', handler: meHandler },
    { method: 'POST', path: '/api/auth/logout', public: true, handler: logoutHandler },
    ...extraRoutes,
  ].map((route) => {
    if (!route || typeof route.path !== 'string' || !route.path.startsWith('/api/')) {
      throw new Error('Every route must have an absolute /api/ path');
    }
    if (typeof route.handler !== 'function') {
      throw new Error(`Route ${route.path} must have a handler function`);
    }
    return { ...route, method: String(route.method).toUpperCase() };
  });

  return async function handler(req, res) {
    try {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        sendJson(res, 400, { error: 'bad_request', message: 'Malformed request URL.' });
        return;
      }

      const pathname = url.pathname;
      const isApi = pathname === '/api' || pathname.startsWith('/api/');

      if (!isApi) {
        if (serveStatic(req, res, pathname, { publicDir })) return;
        sendJson(res, 404, { error: 'not_found', message: 'No such page.' });
        return;
      }

      const pathMatches = routes.filter((route) => route.path === pathname);
      if (pathMatches.length === 0) {
        sendJson(res, 404, { error: 'not_found', message: 'No such endpoint.' });
        return;
      }

      const route = pathMatches.find((candidate) => candidate.method === req.method);
      if (!route) {
        const allowed = [...new Set(pathMatches.map((candidate) => candidate.method))].join(', ');
        sendJson(
          res,
          405,
          { error: 'method_not_allowed', message: `Use ${allowed} for this endpoint.` },
          { Allow: allowed },
        );
        return;
      }

      if (isStateChanging(req.method) && !hasAllowedOrigin(req)) {
        sendJson(res, 403, {
          error: 'forbidden_origin',
          message: 'Cross-origin requests are not allowed.',
        });
        return;
      }

      let auth = null;
      if (!route.public) {
        const token = getSessionToken(req);
        auth = token ? authenticateSession(db, clock, token) : null;
        if (!auth) {
          sendJson(res, 401, { error: 'unauthenticated', message: 'Staff login required.' });
          return;
        }

        const allowed = isAuthorized(auth.user, {
          permission: route.permission ?? null,
          roles: route.roles ?? null,
        });
        if (!allowed) {
          sendJson(res, 403, {
            error: 'forbidden',
            message: 'Your role is not permitted to perform this action.',
          });
          return;
        }
      }

      const result = await route.handler({
        req,
        res,
        url,
        db,
        clock,
        logger,
        auth,
        token: auth?.token ?? null,
      });

      if (!res.writableEnded) {
        if (result && typeof result === 'object') {
          sendJson(res, result.status ?? 200, result.body ?? {}, result.headers ?? {});
        } else {
          res.end();
        }
      }
    } catch (error) {
      if (error instanceof HttpError) {
        if (!res.headersSent) {
          sendJson(res, error.statusCode, { error: error.code, message: error.message });
        } else {
          res.destroy();
        }
        return;
      }

      logger.error(`[toolroom] request failed: ${error.message}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error', message: 'Unexpected server error.' });
      } else {
        res.destroy();
      }
    }
  };
}
