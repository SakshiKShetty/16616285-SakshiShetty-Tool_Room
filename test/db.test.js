import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createClock } from '../src/clock.js';
import { appendAuditEvent, verifyAuditChain } from '../src/db/audit.js';
import { openDatabase, withImmediateTransaction } from '../src/db/connection.js';
import { initializeDatabase } from '../src/db/init.js';
import { migrate, SCHEMA_VERSION } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';

function freshDb() {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

test('connection PRAGMAs and migration version are applied once', () => {
  const db = openDatabase(':memory:');
  try {
    const fk = db.prepare('PRAGMA foreign_keys').get();
    const timeout = db.prepare('PRAGMA busy_timeout').get();
    assert.equal(fk.foreign_keys, 1);
    assert.equal(timeout.timeout, 5000);

    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
    const first = migrate(db);
    assert.deepEqual(first, { schemaVersion: SCHEMA_VERSION, previousVersion: 0, applied: true });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);

    const second = migrate(db);
    assert.deepEqual(second, { schemaVersion: SCHEMA_VERSION, previousVersion: SCHEMA_VERSION, applied: false });

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => row.name);
    assert.deepEqual(tables, [
      'app_meta',
      'audit_events',
      'calibration_records',
      'explanations',
      'gauge_returns',
      'gauges',
      'idempotency_keys',
      'jobs',
      'loans',
      'operators',
      'reservations',
      'sessions',
      'tool_returns',
      'tools',
      'users',
    ]);
  } finally {
    db.close();
  }
});

test('audit_events is append-only at the SQLite trigger level and stays hash-valid', () => {
  const db = freshDb();
  try {
    const event = withImmediateTransaction(db, () =>
      appendAuditEvent(db, {
        occurredAtMs: Date.parse('2026-11-10T09:00:00+05:30'),
        actorLabel: 'TEST',
        action: 'TEST_EVENT',
        entityType: 'test',
        entityId: '1',
        payload: { b: 2, a: 1 },
      }),
    );
    assert.equal(verifyAuditChain(db).ok, true);
    assert.equal(
      db.prepare('SELECT payload_json FROM audit_events WHERE id = ?').get(event.id).payload_json,
      '{"a":1,"b":2}',
    );

    assert.throws(
      () => db.prepare("UPDATE audit_events SET action = 'TAMPERED' WHERE id = ?").run(event.id),
      /audit_events is append-only/,
    );
    assert.throws(
      () => db.prepare('DELETE FROM audit_events WHERE id = ?').run(event.id),
      /audit_events is append-only/,
    );
    assert.equal(verifyAuditChain(db).count, 1);
  } finally {
    db.close();
  }
});

test('schema guards enforce one open gauge loan, one active reservation and valid rows', () => {
  const db = freshDb();
  try {
    initializeDatabase(db, { clock: createClock() });
    const asOf = Date.parse('2026-11-10T09:00:00+05:30');
    const lakshmiId = db.prepare("SELECT id FROM users WHERE username = 'lakshmi'").get().id;

    // G-001 already has an open seed loan.
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO loans
               (kind, item_id, operator_badge, job_id, qty_issued, qty_open, status,
                issued_at_ms, origin, issued_by)
             VALUES ('GAUGE', 'G-001', 'B-0102', NULL, 1, 1, 'OPEN', ?, 'LIVE', ?)`,
          )
          .run(asOf, lakshmiId),
      /UNIQUE constraint failed/,
    );

    // G-002 already has an active seed reservation.
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO reservations
               (gauge_id, for_operator, job_id, starts_at_ms, ends_at_ms, status,
                origin, created_by, created_at_ms)
             VALUES ('G-002', 'B-0102', 'J-5501', ?, ?, 'ACTIVE', 'LIVE', ?, ?)`,
          )
          .run(asOf, asOf + 3_600_000, lakshmiId, asOf),
      /UNIQUE constraint failed/,
    );

    // Counted stock cannot become negative.
    assert.throws(() => db.prepare("UPDATE tools SET on_hand = -1 WHERE id = 'T-102'").run(), /CHECK constraint failed/);

    // Loan identity is immutable even though the status projection can change.
    assert.throws(
      () => db.prepare("UPDATE loans SET operator_badge = 'B-0101' WHERE item_id = 'G-001'").run(),
      /loan identity fields are immutable/,
    );
  } finally {
    db.close();
  }
});

test('tool return trigger rejects over-returning issued quantity', () => {
  const db = freshDb();
  try {
    initializeDatabase(db, { clock: createClock() });
    const asOf = Date.parse('2026-11-10T09:00:00+05:30');
    const lakshmiId = db.prepare("SELECT id FROM users WHERE username = 'lakshmi'").get().id;
    const loanId = db.prepare("SELECT id FROM loans WHERE item_id = 'T-101' AND status = 'OPEN'").get().id;

    assert.throws(
      () =>
        withImmediateTransaction(db, () => {
          const event = appendAuditEvent(db, {
            occurredAtMs: asOf,
            actorUserId: lakshmiId,
            actorLabel: 'lakshmi',
            action: 'TOOL_RETURNED',
            entityType: 'loan',
            entityId: String(loanId),
            payload: { qty: 3, disposition: 'GOOD' },
          });
          db.prepare(
            `INSERT INTO tool_returns
               (loan_id, qty, disposition, returned_at_ms, returned_by, event_id)
             VALUES (?, 3, 'GOOD', ?, ?, ?)`,
          ).run(loanId, asOf, lakshmiId, event.id);
        }),
      /tool return exceeds remaining issued quantity/,
    );

    // The failed transaction rolled back, including its audit event.
    assert.equal(verifyAuditChain(db).count, 8);
  } finally {
    db.close();
  }
});

test('seed marker prevents reseeding on a second initialization', () => {
  const db = openDatabase(':memory:');
  try {
    const first = initializeDatabase(db, { clock: createClock() });
    assert.equal(first.migration.applied, true);
    assert.equal(first.seed.seeded, true);

    const seededAtBefore = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_completed_at_ms'").get().value;
    const hashBefore = db.prepare('SELECT event_hash FROM audit_events ORDER BY id DESC LIMIT 1').get().event_hash;

    const second = initializeDatabase(db, { clock: createClock('2026-11-12T10:00:00+05:30') });
    assert.equal(second.migration.applied, false);
    assert.equal(second.seed.seeded, false);
    assert.equal(second.seed.seedVersion, '1');
    assert.equal(
      db.prepare("SELECT value FROM app_meta WHERE key = 'seed_completed_at_ms'").get().value,
      seededAtBefore,
    );
    assert.equal(verifyAuditChain(db).ok, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n, 8);
    assert.equal(db.prepare('SELECT event_hash FROM audit_events ORDER BY id DESC LIMIT 1').get().event_hash, hashBefore);

    // Removing the marker from a non-empty database must refuse to seed, not duplicate.
    db.prepare("DELETE FROM app_meta WHERE key = 'seed_version'").run();
    assert.throws(() => seedDatabase(db, { clock: createClock() }), /Refusing to seed/);
  } finally {
    db.close();
  }
});
