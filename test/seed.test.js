import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyPin } from '../src/auth/pin.js';
import { createClock, istDateString, toIstIso } from '../src/clock.js';
import { openDatabase } from '../src/db/connection.js';
import { initializeDatabase } from '../src/db/init.js';
import { EXPECTED_SEED_COUNTS, getSeedCounts } from '../src/db/seed.js';

function seededDb() {
  const db = openDatabase(':memory:');
  const init = initializeDatabase(db, { clock: createClock() });
  return { db, init };
}

function ms(iso) {
  return Date.parse(iso);
}

function plainRows(rows) {
  return rows.map((row) => ({ ...row }));
}

test('clock formats instants in IST and derives the IST calendar date', () => {
  const clock = createClock('2026-11-10T09:00:00+05:30');
  assert.equal(clock.mode, 'fixed');
  assert.equal(clock.nowIso(), '2026-11-10T09:00:00.000+05:30');
  assert.equal(clock.today(), '2026-11-10');

  // 2026-11-10T18:30Z is already 2026-11-11 00:00 IST.
  const lateUtc = new Date('2026-11-10T18:30:00.000Z');
  assert.equal(toIstIso(lateUtc), '2026-11-11T00:00:00.000+05:30');
  assert.equal(istDateString(lateUtc), '2026-11-11');
  assert.equal(createClock('live').mode, 'live');
  assert.throws(() => createClock('2026-11-10T09:00:00'), /explicit offset/);
  assert.throws(() => createClock('not-a-date+05:30'), /not a valid timestamp/);
});

test('seed matches the candidate brief: users, operators, jobs, gauges, tools', () => {
  const { db, init } = seededDb();
  try {
    assert.equal(init.migration.applied, true);
    assert.equal(init.seed.seeded, true);
    assert.equal(init.auditChain.ok, true);
    assert.deepEqual(getSeedCounts(db), { ...EXPECTED_SEED_COUNTS, auditEvents: 8 });

    const users = db
      .prepare('SELECT username, display_name, role, active, pin_hash FROM users ORDER BY id')
      .all();
    assert.deepEqual(
      users.map(({ username, display_name, role, active }) => ({ username, display_name, role, active })),
      [
        { username: 'lakshmi', display_name: 'Lakshmi', role: 'keeper', active: 1 },
        { username: 'ramesh', display_name: 'Ramesh', role: 'supervisor', active: 1 },
        { username: 'devraj', display_name: 'Devraj', role: 'quality', active: 1 },
      ],
    );
    assert.equal(verifyPin('1111', users[0].pin_hash), true);
    assert.equal(verifyPin('3333', users[1].pin_hash), true);
    assert.equal(verifyPin('4444', users[2].pin_hash), true);
    assert.equal(verifyPin('0000', users[0].pin_hash), false);
    for (const user of users) {
      assert.match(user.pin_hash, /^scrypt\$/);
      assert.ok(!['1111', '3333', '4444'].includes(user.pin_hash));
    }

    const operators = plainRows(
      db.prepare('SELECT badge_id, name, active, exit_date FROM operators ORDER BY badge_id').all(),
    );
    assert.deepEqual(operators, [
      { badge_id: 'B-0101', name: 'Ravi', active: 1, exit_date: null },
      { badge_id: 'B-0102', name: 'Meena', active: 1, exit_date: null },
      { badge_id: 'B-0103', name: 'Karthik', active: 0, exit_date: '2026-10-10' },
    ]);

    const jobs = plainRows(db.prepare('SELECT id, machine, part_no FROM jobs ORDER BY id').all());
    assert.deepEqual(jobs, [
      { id: 'J-5501', machine: 'M05', part_no: 'PN-20417' },
      { id: 'J-5502', machine: 'M09', part_no: 'PN-20533' },
      { id: 'J-5503', machine: 'M17', part_no: 'PN-20417' },
    ]);

    const gauges = plainRows(
      db.prepare('SELECT id, description, serial, calibrated_until, status FROM gauges ORDER BY id').all(),
    );
    assert.deepEqual(gauges, [
      {
        id: 'G-001',
        description: 'Vernier caliper 0–150 mm',
        serial: 'VC-2231',
        calibrated_until: '2026-11-08',
        status: 'ISSUED',
      },
      {
        id: 'G-002',
        description: 'Micrometer 0–25 mm',
        serial: 'MM-0412',
        calibrated_until: '2026-11-28',
        status: 'IN_TOOL_ROOM',
      },
      {
        id: 'G-003',
        description: 'Micrometer 25–50 mm',
        serial: 'MM-0413',
        calibrated_until: '2026-11-10',
        status: 'ISSUED',
      },
      {
        id: 'G-004',
        description: 'Bore gauge 18–35 mm',
        serial: 'BG-0077',
        calibrated_until: '2026-11-11',
        status: 'ISSUED',
      },
      {
        id: 'G-005',
        description: 'Height gauge 300 mm',
        serial: 'HG-0150',
        calibrated_until: '2026-12-20',
        status: 'IN_TOOL_ROOM',
      },
      {
        id: 'G-007',
        description: 'Dial indicator 0.01 mm',
        serial: 'DI-0932',
        calibrated_until: '2026-12-05',
        status: 'OUT_FOR_CALIBRATION',
      },
    ]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gauges WHERE id = 'G-006'").get().n, 0);

    const tools = plainRows(
      db.prepare('SELECT id, description, unit, on_hand, min_qty FROM tools ORDER BY id').all(),
    );
    assert.deepEqual(tools, [
      { id: 'T-101', description: 'Carbide drill 8.0 mm', unit: 'pcs', on_hand: 10, min_qty: 4 },
      { id: 'T-102', description: 'End mill 10 mm, 4 flute', unit: 'pcs', on_hand: 6, min_qty: 3 },
      { id: 'T-103', description: 'Insert CNMG 120408 (pcs)', unit: 'pcs', on_hand: 40, min_qty: 20 },
      { id: 'T-104', description: 'Tap M10 x 1.5', unit: 'pcs', on_hand: 3, min_qty: 2 },
    ]);
  } finally {
    db.close();
  }
});

test('seed matches the candidate brief: open loans, reservations and calibration', () => {
  const { db } = seededDb();
  try {
    const loans = db
      .prepare(
        `SELECT id, kind, item_id, operator_badge, job_id, qty_issued, qty_open, status,
                issued_at_ms, origin, issued_by, fulfilled_reservation_id, closed_at_ms
         FROM loans ORDER BY id`,
      )
      .all();
    assert.equal(loans.length, 4);
    assert.deepEqual(
      loans.map(({ id, ...rest }) => rest),
      [
        {
          kind: 'GAUGE',
          item_id: 'G-001',
          operator_badge: 'B-0102',
          job_id: null,
          qty_issued: 1,
          qty_open: 1,
          status: 'OPEN',
          issued_at_ms: ms('2026-11-07T14:10:00+05:30'),
          origin: 'SEED',
          issued_by: null,
          fulfilled_reservation_id: null,
          closed_at_ms: null,
        },
        {
          kind: 'GAUGE',
          item_id: 'G-003',
          operator_badge: 'B-0103',
          job_id: null,
          qty_issued: 1,
          qty_open: 1,
          status: 'OPEN',
          issued_at_ms: ms('2026-11-04T06:15:00+05:30'),
          origin: 'SEED',
          issued_by: null,
          fulfilled_reservation_id: null,
          closed_at_ms: null,
        },
        {
          kind: 'GAUGE',
          item_id: 'G-004',
          operator_badge: 'B-0101',
          job_id: 'J-5502',
          qty_issued: 1,
          qty_open: 1,
          status: 'OPEN',
          issued_at_ms: ms('2026-11-10T06:30:00+05:30'),
          origin: 'SEED',
          issued_by: null,
          fulfilled_reservation_id: null,
          closed_at_ms: null,
        },
        {
          kind: 'TOOL',
          item_id: 'T-101',
          operator_badge: 'B-0101',
          job_id: 'J-5501',
          qty_issued: 2,
          qty_open: 2,
          status: 'OPEN',
          issued_at_ms: ms('2026-11-10T07:00:00+05:30'),
          origin: 'SEED',
          issued_by: null,
          fulfilled_reservation_id: null,
          closed_at_ms: null,
        },
      ],
    );
    // T-104's earlier returned unit is closed and absorbed into on_hand; no open or fabricated dated loan.
    assert.equal(loans.some((loan) => loan.item_id === 'T-104'), false);

    const reservations = db
      .prepare(
        `SELECT id, gauge_id, for_operator, job_id, starts_at_ms, ends_at_ms, status,
                origin, created_by, closed_at_ms
         FROM reservations ORDER BY id`,
      )
      .all();
    assert.deepEqual(
      reservations.map(({ id, ...rest }) => rest),
      [
        {
          gauge_id: 'G-002',
          for_operator: 'B-0102',
          job_id: 'J-5503',
          starts_at_ms: ms('2026-11-11T06:00:00+05:30'),
          ends_at_ms: ms('2026-11-11T14:00:00+05:30'),
          status: 'ACTIVE',
          origin: 'SEED',
          created_by: null,
          closed_at_ms: null,
        },
        {
          gauge_id: 'G-004',
          for_operator: 'B-0102',
          job_id: 'J-5502',
          starts_at_ms: ms('2026-11-11T06:00:00+05:30'),
          ends_at_ms: ms('2026-11-11T10:00:00+05:30'),
          status: 'ACTIVE',
          origin: 'SEED',
          created_by: null,
          closed_at_ms: null,
        },
      ],
    );

    const calibration = db
      .prepare(
        `SELECT id, gauge_id, origin, sent_at_ms, sent_by, returned_at_ms, result,
                result_recorded_by, result_event_id, new_calibrated_until, sent_event_id
         FROM calibration_records`,
      )
      .all();
    assert.equal(calibration.length, 1);
    assert.deepEqual({ ...calibration[0], id: 0, sent_event_id: 0 }, {
      id: 0,
      gauge_id: 'G-007',
      origin: 'SEED',
      sent_at_ms: ms('2026-11-05T09:00:00+05:30'),
      sent_by: null,
      returned_at_ms: null,
      result: null,
      result_recorded_by: null,
      result_event_id: null,
      new_calibrated_until: null,
      sent_event_id: 0,
    });
    assert.equal(calibration[0].sent_event_id > 0, true);

    const audit = db
      .prepare('SELECT id, occurred_at_ms, actor_user_id, actor_label, action, entity_type, entity_id FROM audit_events ORDER BY id')
      .all();
    assert.equal(audit.length, 8);
    assert.deepEqual(
      audit.map((event) => event.action),
      [
        'SEED_LOAN_IMPORTED',
        'SEED_CALIBRATION_SENT_IMPORTED',
        'SEED_LOAN_IMPORTED',
        'SEED_LOAN_IMPORTED',
        'SEED_LOAN_IMPORTED',
        'SEED_RESERVATION_IMPORTED',
        'SEED_RESERVATION_IMPORTED',
        'SEED_COMPLETED',
      ],
    );
    assert.equal(audit.every((event) => event.actor_label === 'SYSTEM_SEED' && event.actor_user_id === null), true);
    for (let i = 1; i < audit.length; i += 1) {
      assert.ok(audit[i].occurred_at_ms >= audit[i - 1].occurred_at_ms, 'audit events are in chronological order');
    }
    assert.deepEqual(
      db.prepare('SELECT key, value FROM app_meta ORDER BY key').all().map((row) => row.key),
      ['seed_clock_mode', 'seed_clock_setting', 'seed_completed_at_ms', 'seed_source', 'seed_version'],
    );
  } finally {
    db.close();
  }
});
