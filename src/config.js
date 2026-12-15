import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_CLOCK_ISO } from './clock.js';

export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function parsePort(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 3000;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw new Error(`PORT must be an integer between 0 and 65535 (got "${text}")`);
  const port = Number(text);
  if (port < 0 || port > 65535) throw new Error(`PORT must be an integer between 0 and 65535 (got "${text}")`);
  return port;
}

function resolveDbPath(value) {
  const text = String(value ?? '').trim();
  const chosen = text || 'data/toolroom.db';
  if (chosen === ':memory:') return ':memory:';
  return path.isAbsolute(chosen) ? chosen : path.resolve(PROJECT_ROOT, chosen);
}

/**
 * Load runtime configuration from environment-like input. The project has no
 * dotenv dependency; `node --env-file=.env src/server.js` can be used to load
 * an optional .env file.
 */
export function loadConfig(env = process.env) {
  const host = String(env.HOST ?? '0.0.0.0').trim() || '0.0.0.0';
  const now = String(env.TOOLROOM_NOW ?? '').trim() || DEMO_CLOCK_ISO;

  return Object.freeze({
    projectRoot: PROJECT_ROOT,
    port: parsePort(env.PORT),
    host,
    dbPath: resolveDbPath(env.TOOLROOM_DB),
    now,
  });
}
