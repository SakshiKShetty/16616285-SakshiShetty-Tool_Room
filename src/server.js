import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from './app.js';
import { createClock } from './clock.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/connection.js';
import { initializeDatabase } from './db/init.js';

/**
 * Open config/database, run migrations and the one-time seed, and construct the
 * request handler. Kept synchronous so startup either succeeds fully or throws
 * before a port is opened.
 */
export function createRuntime({ env = process.env, logger = console, extraRoutes = [] } = {}) {
  const config = loadConfig(env);
  const clock = createClock(config.now);
  const db = openDatabase(config.dbPath);

  try {
    const init = initializeDatabase(db, { clock });
    const handler = createApp({ db, clock, logger, extraRoutes });

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } catch (error) {
        logger.error(`[toolroom] database close failed: ${error.message}`);
      }
    };

    return { config, clock, db, init, handler, close };
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve the original startup failure.
    }
    throw error;
  }
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * Start the HTTP server and return its handle. Tests use port 0 via env.PORT.
 */
export async function startServer({ env = process.env, logger = console, extraRoutes = [] } = {}) {
  const runtime = createRuntime({ env, logger, extraRoutes });
  const server = createServer(runtime.handler);

  server.on('clientError', (_error, socket) => {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    }
  });

  try {
    await listen(server, runtime.config.port, runtime.config.host);
  } catch (error) {
    runtime.close();
    throw error;
  }

  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : runtime.config.port;
  const { config, clock, init } = runtime;

  logger.log(`[toolroom] listening on http://${config.host}:${actualPort}`);
  logger.log(`[toolroom] health: http://localhost:${actualPort}/api/health`);
  logger.log(
    `[toolroom] database: ${config.dbPath} (schema v${init.migration.schemaVersion}, seed v${init.seed.seedVersion}, seed ${init.seed.seeded ? 'applied' : 'already present'})`,
  );
  logger.log(
    `[toolroom] audit chain: ok (${init.auditChain.count} events); clock: ${clock.mode} ${clock.nowIso()}`,
  );

  server.on('error', (error) => {
    logger.error(`[toolroom] server error: ${error.message}`);
  });

  let closing = null;
  const close = () => {
    if (closing) return closing;
    closing = (async () => {
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      });
      runtime.close();
    })();
    return closing;
  };

  return {
    server,
    runtime,
    port: actualPort,
    host: config.host,
    url: `http://localhost:${actualPort}`,
    close,
  };
}

const isEntryPoint =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  let running = null;
  try {
    running = await startServer();
  } catch (error) {
    console.error(`[toolroom] failed to start: ${error.message}`);
    process.exitCode = 1;
  }

  if (running) {
    let stopping = false;
    const shutdown = (signal) => {
      if (stopping) return;
      stopping = true;
      console.log(`[toolroom] ${signal} received; shutting down`);
      running
        .close()
        .then(() => process.exit(0))
        .catch((error) => {
          console.error(`[toolroom] shutdown failed: ${error.message}`);
          process.exit(1);
        });
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  }
}
