import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { openDatabase } from '../src/db/connection.js';
import { verifyAuditChain } from '../src/db/audit.js';
import { getSeedCounts } from '../src/db/seed.js';
import { startServer } from '../src/server.js';

function tempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolroom-test-'));
  return { dir, dbPath: path.join(dir, 'toolroom.db') };
}

function makeLogger() {
  const lines = [];
  return {
    lines,
    log: (...args) => lines.push(args.join(' ')),
    error: (...args) => lines.push(`ERROR ${args.join(' ')}`),
  };
}

test('server starts, health works, and restart reuses the seeded database without reseeding', async () => {
  const { dir, dbPath } = tempDbPath();
  const env = {
    PORT: '0',
    HOST: '127.0.0.1',
    TOOLROOM_DB: dbPath,
    TOOLROOM_NOW: '2026-11-10T09:00:00+05:30',
  };

  try {
    const firstLog = makeLogger();
    const first = await startServer({ env, logger: firstLog });
    try {
      assert.equal(first.host, '127.0.0.1');
      assert.ok(first.port > 0);
      assert.match(firstLog.lines.join('\n'), /seed applied/);
      assert.match(firstLog.lines.join('\n'), /audit chain: ok \(8 events\)/);

      const response = await fetch(`${first.url}/api/health`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^application\/json; charset=utf-8$/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');

      const body = await response.json();
      assert.deepEqual(body, {
        status: 'ok',
        service: 'toolroom',
        clock: {
          mode: 'fixed',
          now: '2026-11-10T09:00:00.000+05:30',
          today: '2026-11-10',
        },
        database: {
          connected: true,
          schemaVersion: 1,
          seeded: true,
          seedVersion: '1',
        },
      });

      const wrongMethod = await fetch(`${first.url}/api/health`, { method: 'POST' });
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get('allow'), 'GET');
      assert.deepEqual(await wrongMethod.json(), {
        error: 'method_not_allowed',
        message: 'Use GET for this endpoint.',
      });

      const page = await fetch(`${first.url}/`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /^text\/html; charset=utf-8$/);
      assert.match(await page.text(), /<div id="app"/);

      const missingApi = await fetch(`${first.url}/api/does-not-exist`);
      assert.equal(missingApi.status, 404);
      assert.deepEqual(await missingApi.json(), {
        error: 'not_found',
        message: 'No such endpoint.',
      });
    } finally {
      await first.close();
    }

    assert.equal(fs.existsSync(dbPath), true);

    const secondLog = makeLogger();
    const second = await startServer({ env, logger: secondLog });
    try {
      assert.match(secondLog.lines.join('\n'), /seed already present/);
      const response = await fetch(`${second.url}/api/health`);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.database.seeded, true);
      assert.equal(body.database.seedVersion, '1');
    } finally {
      await second.close();
    }

    // Reopen the file after both servers stopped and verify persisted seed/audit state.
    const db = openDatabase(dbPath);
    try {
      assert.deepEqual(getSeedCounts(db), {
        users: 3,
        operators: 3,
        jobs: 3,
        gauges: 6,
        tools: 4,
        loans: 4,
        openLoans: 4,
        reservations: 2,
        activeReservations: 2,
        calibrationRecords: 1,
        explanations: 0,
        seedAuditEvents: 8,
        auditEvents: 8,
      });
      assert.equal(verifyAuditChain(db).ok, true);
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server startup fails clearly on an invalid business clock and releases resources', async () => {
  const { dir, dbPath } = tempDbPath();
  try {
    const logs = makeLogger();
    await assert.rejects(
      () =>
        startServer({
          env: { PORT: '0', HOST: '127.0.0.1', TOOLROOM_DB: dbPath, TOOLROOM_NOW: 'not-a-timestamp' },
          logger: logs,
        }),
      /TOOLROOM_NOW must be "live" or an ISO-8601 timestamp with an explicit offset/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
