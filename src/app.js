function sendJson(res, statusCode, body, extraHeaders = {}) {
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

/**
 * Build the HTTP request handler. At this foundation stage only the read-only
 * health endpoint exists; the UI, static files and business routes come later.
 */
export function createApp({ db, clock, logger = console }) {
  return function handler(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'bad_request', message: 'Malformed request URL.' });
      return;
    }

    try {
      if (url.pathname === '/api/health') {
        if (req.method !== 'GET') {
          sendJson(
            res,
            405,
            { error: 'method_not_allowed', message: 'Use GET /api/health.' },
            { Allow: 'GET' },
          );
          return;
        }

        try {
          sendJson(res, 200, readHealth(db, clock));
        } catch (error) {
          logger.error(`[toolroom] health check failed: ${error.message}`);
          sendJson(res, 503, {
            status: 'error',
            service: 'toolroom',
            database: { connected: false },
          });
        }
        return;
      }

      sendJson(res, 404, {
        error: 'not_found',
        message: 'No such endpoint. The UI and business routes are not implemented yet.',
      });
    } catch (error) {
      logger.error(`[toolroom] request failed: ${error.message}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error', message: 'Unexpected server error.' });
      } else {
        res.destroy();
      }
    }
  };
}
