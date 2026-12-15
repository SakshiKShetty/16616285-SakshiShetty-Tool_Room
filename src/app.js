import path from 'node:path';

import {
  getSessionToken,
  serializeClearedSessionCookie,
  serializeSessionCookie,
} from './auth/cookies.js';
import { isAuthorized, PERMISSIONS } from './auth/rbac.js';
import { authenticateSession, loginStaff, logoutStaff } from './auth/service.js';
import { toIstIso } from './clock.js';
import { PROJECT_ROOT } from './config.js';
import { lookupOperators } from './domain/codes.js';
import { issueGauge, listGauges, returnGauge } from './domain/gauges.js';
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

async function readJsonObject(req, { limitBytes = 4096, message = 'Send a JSON object.' } = {}) {
  const body = await readJsonBody(req, { limitBytes });
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_request', message);
  }
  return body;
}

function actorFromAuth(auth) {
  return { id: auth.user.id, username: auth.user.username, role: auth.user.role };
}

function toActionResult(result) {
  if (!result.ok) {
    const body = { error: result.error, message: result.message };
    if (result.details !== undefined) body.details = result.details;
    return { status: result.status, body };
  }
  return { status: result.status, body: result.body };
}

function operatorListHandler({ db, url }) {
  const query = url.searchParams.get('query') ?? '';
  if (query.length > 64) throw new HttpError(400, 'invalid_query', 'Operator query is too long.');
  return { status: 200, body: { operators: lookupOperators(db, query).operators } };
}

function gaugeListHandler({ db, clock }) {
  return {
    status: 200,
    body: {
      asOf: clock.nowIso(),
      today: clock.today(),
      gauges: listGauges(db, clock),
    },
  };
}

async function gaugeIssueHandler({ req, db, clock, auth }) {
  const body = await readJsonObject(req, { message: 'Send a JSON object with operator and code.' });
  const operator = typeof body.operator === 'string' ? body.operator.trim() : '';
  const code = typeof body.code === 'string' ? body.code.trim() : '';

  if (operator === '' || operator.length > 64 || code === '' || code.length > 64) {
    throw new HttpError(
      400,
      'invalid_request',
      'Operator (badge or name) and gauge code/serial are required (max 64 characters each).',
    );
  }

  let jobQuery = null;
  if (body.job !== undefined && body.job !== null) {
    if (typeof body.job !== 'string' || body.job.trim().length > 64) {
      throw new HttpError(400, 'invalid_request', 'Job must be a job code (max 64 characters) or omitted.');
    }
    jobQuery = body.job.trim() === '' ? null : body.job.trim();
  }

  return toActionResult(
    issueGauge(db, clock, {
      actor: actorFromAuth(auth),
      operatorQuery: operator,
      gaugeQuery: code,
      jobQuery,
    }),
  );
}

async function gaugeReturnHandler({ req, db, clock, auth }) {
  const body = await readJsonObject(req, { message: 'Send a JSON object with code and condition.' });
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const condition = typeof body.condition === 'string' ? body.condition.trim().toUpperCase() : '';
  const notes = body.notes ?? null;

  if (code === '' || code.length > 64) {
    throw new HttpError(400, 'invalid_request', 'Gauge code or serial is required (max 64 characters).');
  }
  if (condition !== 'INTACT' && condition !== 'DAMAGED') {
    throw new HttpError(400, 'invalid_condition', 'Condition must be INTACT or DAMAGED.');
  }
  if (notes !== null && (typeof notes !== 'string' || notes.length > 500)) {
    throw new HttpError(400, 'invalid_request', 'Notes must be text up to 500 characters.');
  }

  return toActionResult(
    returnGauge(db, clock, {
      actor: actorFromAuth(auth),
      gaugeQuery: code,
      condition,
      notes,
    }),
  );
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
    {
      method: 'GET',
      path: '/api/operators',
      permission: PERMISSIONS.WINDOW_OPERATE,
      handler: operatorListHandler,
    },
    {
      method: 'GET',
      path: '/api/gauges',
      permission: PERMISSIONS.VIEW_OPERATIONS,
      handler: gaugeListHandler,
    },
    {
      method: 'POST',
      path: '/api/gauges/issue',
      permission: PERMISSIONS.WINDOW_OPERATE,
      handler: gaugeIssueHandler,
    },
    {
      method: 'POST',
      path: '/api/gauges/return',
      permission: PERMISSIONS.WINDOW_OPERATE,
      handler: gaugeReturnHandler,
    },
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
