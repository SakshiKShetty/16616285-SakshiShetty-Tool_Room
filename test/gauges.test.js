import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { verifyAuditChain } from '../src/db/audit.js';
import { startServer } from '../src/server.js';

const STAFF = Object.freeze({
  lakshmi: { username: 'lakshmi', pin: '1111' },
  ramesh: { username: 'ramesh', pin: '3333' },
  devraj: { username: 'devraj', pin: '4444' },
});

function makeLogger() {
  const lines = [];
  return {
    lines,
    log: (...args) => lines.push(args.join(' ')),
    error: (...args) => lines.push(`ERROR ${args.join(' ')}`),
  };
}

function tempEnv(now = '2026-11-10T09:00:00+05:30') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolroom-gauge-'));
  return {
    dir,
    env: {
      PORT: '0',
      HOST: '127.0.0.1',
      TOOLROOM_DB: path.join(dir, 'toolroom.db'),
      TOOLROOM_NOW: now,
    },
  };
}

async function loginAs(base, account) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
  });
  assert.equal(response.status, 200, `login ${account.username}`);
  const setCookies = response.headers.getSetCookie();
  assert.equal(setCookies.length, 1);
  return setCookies[0].split(';')[0];
}

async function call(base, cookie, route, { method = 'GET', body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data, headers: response.headers };
}

function actions(db, sinceId = 0) {
  return db
    .prepare('SELECT id, action, entity_type, entity_id, actor_label, payload_json FROM audit_events WHERE id > ? ORDER BY id')
    .all(sinceId);
}

function uniqueSeededLoans(db) {
  return db
    .prepare(
      `SELECT id, kind, item_id, operator_badge, job_id, qty_issued, qty_open, status,
              issued_at_ms, origin, issued_by, closed_at_ms
       FROM loans WHERE origin = 'SEED' ORDER BY id`,
    )
    .all()
    .map((row) => ({ ...row }));
}

test('seeded gauge register and operator lookup match the brief before any action', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const cookie = await loginAs(base, STAFF.lakshmi);
    const register = await call(base, cookie, '/api/gauges');
    assert.equal(register.status, 200);
    assert.equal(register.data.today, '2026-11-10');
    assert.equal(register.data.asOf, '2026-11-10T09:00:00.000+05:30');
    assert.deepEqual(
      register.data.gauges.map((gauge) => gauge.id),
      ['G-001', 'G-002', 'G-003', 'G-004', 'G-005', 'G-007'],
    );

    const byId = Object.fromEntries(register.data.gauges.map((gauge) => [gauge.id, gauge]));
    assert.equal(byId['G-001'].status, 'ISSUED');
    assert.equal(byId['G-001'].calibration.state, 'EXPIRED');
    assert.equal(byId['G-001'].openLoan.operator.badgeId, 'B-0102');
    assert.equal(byId['G-001'].openLoan.jobId, null);
    assert.equal(byId['G-001'].openLoan.overdueCalibrationWhileOut, true);
    assert.equal(byId['G-001'].activeReservation, null);

    assert.equal(byId['G-002'].status, 'IN_TOOL_ROOM');
    assert.equal(byId['G-002'].openLoan, null);
    assert.equal(byId['G-002'].activeReservation.forOperator.badgeId, 'B-0102');
    assert.equal(byId['G-002'].activeReservation.job.id, 'J-5503');
    assert.equal(byId['G-002'].activeReservation.startsAt, '2026-11-11T06:00:00.000+05:30');
    assert.equal(byId['G-002'].activeReservation.endsAt, '2026-11-11T14:00:00.000+05:30');
    assert.equal(byId['G-002'].activeReservation.inWindow, false);

    assert.equal(byId['G-003'].status, 'ISSUED');
    assert.equal(byId['G-003'].calibration.state, 'DUE_TODAY');
    assert.equal(byId['G-003'].openLoan.operator.name, 'Karthik');
    assert.equal(byId['G-003'].openLoan.operator.active, false);
    assert.equal(byId['G-003'].openLoan.operator.exitDate, '2026-10-10');
    assert.equal(byId['G-003'].openLoan.jobId, null);
    assert.equal(byId['G-003'].openLoan.overdueCalibrationWhileOut, false);

    assert.equal(byId['G-004'].status, 'ISSUED');
    assert.equal(byId['G-004'].calibration.state, 'DUE_SOON');
    assert.equal(byId['G-004'].calibration.daysUntil, 1);
    assert.equal(byId['G-004'].openLoan.operator.badgeId, 'B-0101');
    assert.equal(byId['G-004'].openLoan.jobId, 'J-5502');
    assert.equal(byId['G-004'].activeReservation.forOperator.badgeId, 'B-0102');
    assert.equal(byId['G-004'].activeReservation.job.id, 'J-5502');
    assert.equal(byId['G-004'].activeReservation.endsAt, '2026-11-11T10:00:00.000+05:30');

    assert.equal(byId['G-005'].status, 'IN_TOOL_ROOM');
    assert.equal(byId['G-005'].calibration.state, 'OK');
    assert.equal(byId['G-005'].openLoan, null);
    assert.equal(byId['G-005'].activeReservation, null);

    assert.equal(byId['G-007'].status, 'OUT_FOR_CALIBRATION');
    assert.equal(byId['G-007'].openLoan, null);
    assert.equal(byId['G-007'].activeReservation, null);

    // Operator lookup by badge or name; inactive operators are visible but flagged.
    const all = await call(base, cookie, '/api/operators');
    assert.deepEqual(
      all.data.operators.map((operator) => operator.badgeId),
      ['B-0101', 'B-0102', 'B-0103'],
    );
    const byBadge = await call(base, cookie, '/api/operators?query=b0101');
    assert.deepEqual(byBadge.data.operators, [
      { badgeId: 'B-0101', name: 'Ravi', active: true, exitDate: null },
    ]);
    const byName = await call(base, cookie, '/api/operators?query=Meena');
    assert.deepEqual(byName.data.operators, [
      { badgeId: 'B-0102', name: 'Meena', active: true, exitDate: null },
    ]);
    const karthik = await call(base, cookie, '/api/operators?query=Karthik');
    assert.equal(karthik.data.operators.length, 1);
    assert.equal(karthik.data.operators[0].active, false);
    assert.equal(karthik.data.operators[0].exitDate, '2026-10-10');
    const partial = await call(base, cookie, '/api/operators?query=av');
    assert.deepEqual(partial.data.operators.map((operator) => operator.name), ['Ravi']);

    // The seed is untouched: 4 seeded loans, all still open.
    const db = instance.runtime.db;
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM loans WHERE origin = 'SEED'").get().n, 4);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM loans WHERE origin = 'SEED' AND status = 'OPEN'").get().n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM gauge_returns').get().n, 0);

    const js = await fetch(`${base}/js/app.js`);
    const jsText = await js.text();
    assert.match(jsText, /\/api\/gauges\/issue/);
    assert.match(jsText, /\/api\/gauges\/return/);
    assert.match(jsText, /\/api\/operators/);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('G-001: expired block, intact return of an expired-while-out loan, no reissue', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const db = instance.runtime.db;
    const cookie = await loginAs(base, STAFF.lakshmi);
    const seededBefore = uniqueSeededLoans(db);
    const g001Loan = seededBefore.find((loan) => loan.item_id === 'G-001');
    const startAuditId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').get().id;

    // Still out: expiry is checked before availability, so the hard block is explicit.
    const whileOut = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-001' },
    });
    assert.equal(whileOut.status, 409);
    assert.equal(whileOut.data.error, 'gauge_expired');
    assert.equal(whileOut.data.details.gaugeId, 'G-001');
    assert.equal(whileOut.data.details.calibratedUntil, '2026-11-08');

    // Return by serial alias (VC2231, lowercase, no dash) is accepted even though expired.
    const returned = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: ' vc2231 ', condition: 'INTACT', notes: 'Returned by Meena at shift end' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.data.loan.id, g001Loan.id);
    assert.equal(returned.data.loan.status, 'CLOSED');
    assert.equal(returned.data.loan.operator.badgeId, 'B-0102');
    assert.equal(returned.data.loan.operator.active, true);
    assert.equal(returned.data.loan.jobId, null);
    assert.equal(returned.data.gauge.id, 'G-001');
    assert.equal(returned.data.gauge.status, 'IN_TOOL_ROOM');
    assert.equal(returned.data.gauge.calibration.state, 'EXPIRED');
    assert.equal(returned.data.reservationHold, null);
    assert.deepEqual(returned.data.cancelledReservations, []);
    assert.ok(returned.data.warnings.some((warning) => warning.code === 'CALIBRATION_EXPIRED'));

    // Seeded loan row is preserved (same id, operator, issue time) and now closed.
    const g001After = db
      .prepare('SELECT * FROM loans WHERE id = ?')
      .get(g001Loan.id);
    assert.equal(g001After.status, 'CLOSED');
    assert.equal(g001After.qty_issued, 1);
    assert.equal(g001After.qty_open, 0);
    assert.equal(g001After.operator_badge, 'B-0102');
    assert.equal(g001After.job_id, null);
    assert.equal(g001After.issued_at_ms, Date.parse('2026-11-07T14:10:00+05:30'));
    assert.equal(g001After.origin, 'SEED');
    assert.equal(g001After.issued_by, null);
    assert.equal(g001After.closed_at_ms, Date.parse('2026-11-10T09:00:00+05:30'));

    const returnRows = db.prepare('SELECT * FROM gauge_returns ORDER BY id').all();
    assert.equal(returnRows.length, 1);
    assert.equal(returnRows[0].loan_id, g001Loan.id);
    assert.equal(returnRows[0].condition, 'INTACT');
    assert.equal(returnRows[0].returned_by, 1);
    assert.match(returnRows[0].notes, /Returned by Meena/);

    // Other seeded loans were not touched.
    const seededAfter = uniqueSeededLoans(db);
    for (const before of seededBefore) {
      if (before.item_id === 'G-001') continue;
      const after = seededAfter.find((loan) => loan.id === before.id);
      assert.deepEqual(after, before, `seed loan ${before.item_id} unchanged`);
    }

    // Back in the room, but expired: reissue is refused and no loan row is created.
    const reissue = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'B-0101', code: 'G-001' },
    });
    assert.equal(reissue.status, 409);
    assert.equal(reissue.data.error, 'gauge_expired');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM loans WHERE item_id = 'G-001'").get().n, 1);
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-001'").get().status, 'IN_TOOL_ROOM');

    // Second return is rejected and audited; no extra gauge_returns row.
    const secondReturn = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-001', condition: 'INTACT' },
    });
    assert.equal(secondReturn.status, 409);
    assert.equal(secondReturn.data.error, 'no_open_loan');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM gauge_returns').get().n, 1);

    // Audit: both attempts, return + rejection recorded; original issue event unchanged.
    const newEvents = actions(db, startAuditId);
    assert.deepEqual(
      newEvents.map((event) => event.action),
      ['GAUGE_ISSUE_REJECTED', 'GAUGE_RETURNED', 'GAUGE_ISSUE_REJECTED', 'GAUGE_RETURN_REJECTED'],
    );
    const returnedEvent = newEvents.find((event) => event.action === 'GAUGE_RETURNED');
    const payload = JSON.parse(returnedEvent.payload_json);
    assert.equal(payload.gaugeId, 'G-001');
    assert.equal(payload.condition, 'INTACT');
    assert.equal(payload.operator.badgeId, 'B-0102');
    assert.equal(payload.wasExpiredWhileOut, true);
    assert.equal(payload.gaugeStatusAfter, 'IN_TOOL_ROOM');
    assert.equal(payload.operator.active, true);
    assert.equal(returnedEvent.actor_label, 'lakshmi');
    assert.equal(verifyAuditChain(db).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('G-003: inactive borrower return accepted, inactive issue blocked, due-today issued with warning, no double issue', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const db = instance.runtime.db;
    const cookie = await loginAs(base, STAFF.lakshmi);
    const seededLoan = db
      .prepare("SELECT id, issued_at_ms, operator_badge FROM loans WHERE item_id = 'G-003' AND origin = 'SEED'")
      .get();
    const startAuditId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').get().id;

    // Still issued to Karthik: an active operator cannot double-issue it.
    const beforeReturn = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-003' },
    });
    assert.equal(beforeReturn.status, 409);
    assert.equal(beforeReturn.data.error, 'gauge_unavailable');
    assert.equal(beforeReturn.data.details.openLoan.operator.badgeId, 'B-0103');

    // Inactive Karthik is blocked before any custody change, even on his existing gauge.
    const karthikAttempt = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Karthik', code: 'G-003' },
    });
    assert.equal(karthikAttempt.status, 409);
    assert.equal(karthikAttempt.data.error, 'operator_inactive');
    assert.equal(karthikAttempt.data.details.operator.badgeId, 'B-0103');
    assert.equal(karthikAttempt.data.details.operator.active, false);

    // Return accepted for an inactive borrower, by lowercase serial with spaces.
    const returned = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: ' mm 0413 ', condition: 'INTACT' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.data.loan.id, seededLoan.id);
    assert.equal(returned.data.loan.operator.badgeId, 'B-0103');
    assert.equal(returned.data.loan.operator.active, false);
    assert.equal(returned.data.gauge.status, 'IN_TOOL_ROOM');
    assert.equal(returned.data.gauge.calibration.state, 'DUE_TODAY');
    assert.ok(returned.data.warnings.some((warning) => warning.code === 'DUE_TODAY'));

    // Seed identity fields unchanged; loan now closed.
    const closedSeed = db.prepare('SELECT * FROM loans WHERE id = ?').get(seededLoan.id);
    assert.equal(closedSeed.status, 'CLOSED');
    assert.equal(closedSeed.qty_open, 0);
    assert.equal(closedSeed.operator_badge, 'B-0103');
    assert.equal(closedSeed.issued_at_ms, seededLoan.issued_at_ms);
    assert.equal(closedSeed.origin, 'SEED');

    // Still blocked for Karthik after the gauge is back in the room.
    const karthikAgain = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'B-0103', code: 'G-003' },
    });
    assert.equal(karthikAgain.status, 409);
    assert.equal(karthikAgain.data.error, 'operator_inactive');
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-003'").get().status, 'IN_TOOL_ROOM');

    // Due today is valid through the IST day: issue to an active operator with a warning.
    const issued = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'g003', job: 'j5501' },
    });
    assert.equal(issued.status, 201);
    assert.equal(issued.data.gauge.id, 'G-003');
    assert.equal(issued.data.gauge.status, 'ISSUED');
    assert.equal(issued.data.gauge.calibration.state, 'DUE_TODAY');
    assert.equal(issued.data.loan.status, 'OPEN');
    assert.equal(issued.data.loan.operator.badgeId, 'B-0101');
    assert.equal(issued.data.loan.jobId, 'J-5501');
    assert.equal(issued.data.job.id, 'J-5501');
    assert.equal(issued.data.job.machine, 'M05');
    assert.equal(issued.data.job.partNo, 'PN-20417');
    assert.deepEqual(
      issued.data.warnings.map((warning) => warning.code),
      ['DUE_TODAY'],
    );
    assert.match(issued.data.warnings[0].message, /due for calibration today \(2026-11-10\)/);

    // Immediate double-issue attempt is refused; only one open loan exists for G-003.
    const doubleIssue = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-003' },
    });
    assert.equal(doubleIssue.status, 409);
    assert.equal(doubleIssue.data.error, 'gauge_unavailable');
    assert.equal(doubleIssue.data.details.openLoan.operator.badgeId, 'B-0101');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM loans WHERE item_id = 'G-003'").get().n, 2);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM loans WHERE item_id = 'G-003' AND status = 'OPEN'").get().n,
      1,
    );

    // Audit covers return, issue, rejections; every row remains hash-chained.
    const newEvents = actions(db, startAuditId);
    assert.deepEqual(
      newEvents.map((event) => event.action),
      [
        'GAUGE_ISSUE_REJECTED',
        'GAUGE_ISSUE_REJECTED',
        'GAUGE_RETURNED',
        'GAUGE_ISSUE_REJECTED',
        'GAUGE_ISSUED',
        'GAUGE_ISSUE_REJECTED',
      ],
    );
    const issuedEvent = newEvents.find((event) => event.action === 'GAUGE_ISSUED');
    const payload = JSON.parse(issuedEvent.payload_json);
    assert.equal(payload.gaugeId, 'G-003');
    assert.equal(payload.operator.badgeId, 'B-0101');
    assert.equal(payload.jobId, 'J-5501');
    assert.equal(payload.calibrationState, 'DUE_TODAY');
    assert.equal(issuedEvent.actor_label, 'lakshmi');
    assert.equal(verifyAuditChain(db).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('G-004: intact return keeps the reservation hold; holder claims inside the window', async () => {
  const { dir, env } = tempEnv();
  let instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const db = instance.runtime.db;
    const cookie = await loginAs(base, STAFF.lakshmi);
    const seedLoan = db
      .prepare("SELECT id, issued_at_ms, operator_badge, job_id FROM loans WHERE item_id = 'G-004' AND origin = 'SEED'")
      .get();
    const reservationBefore = db
      .prepare("SELECT * FROM reservations WHERE gauge_id = 'G-004' AND status = 'ACTIVE'")
      .get();
    assert.ok(reservationBefore);

    // Still issued to Ravi: no double issue.
    const beforeReturn = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-004' },
    });
    assert.equal(beforeReturn.status, 409);
    assert.equal(beforeReturn.data.error, 'gauge_unavailable');

    // Intact return: closes seed loan, keeps the active reservation holding the gauge.
    const returned = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'bg0077', condition: 'INTACT', notes: 'Returned after J-5502' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.data.loan.id, seedLoan.id);
    assert.equal(returned.data.loan.status, 'CLOSED');
    assert.equal(returned.data.gauge.status, 'IN_TOOL_ROOM');
    assert.equal(returned.data.gauge.calibration.state, 'DUE_SOON');
    assert.equal(returned.data.reservationHold.id, reservationBefore.id);
    assert.equal(returned.data.reservationHold.forOperator.badgeId, 'B-0102');
    assert.equal(returned.data.reservationHold.job.id, 'J-5502');
    assert.equal(returned.data.reservationHold.status, 'ACTIVE');
    assert.deepEqual(returned.data.cancelledReservations, []);
    assert.deepEqual(
      returned.data.warnings.map((warning) => warning.code),
      ['DUE_SOON', 'RESERVED_HOLD'],
    );
    assert.equal(
      db.prepare('SELECT status FROM reservations WHERE id = ?').get(reservationBefore.id).status,
      'ACTIVE',
    );

    // Before the window: others blocked, holder not yet allowed.
    const otherBeforeWindow = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-004' },
    });
    assert.equal(otherBeforeWindow.status, 409);
    assert.equal(otherBeforeWindow.data.error, 'gauge_reserved');
    assert.equal(otherBeforeWindow.data.details.reservation.id, reservationBefore.id);

    const holderBeforeWindow = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-004', job: 'J-5502' },
    });
    assert.equal(holderBeforeWindow.status, 409);
    assert.equal(holderBeforeWindow.data.error, 'reservation_not_started');

    // G-002 (in room, reserved for Meena/J-5503) is likewise blocked to others today.
    const g002Other = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-002' },
    });
    assert.equal(g002Other.status, 409);
    assert.equal(g002Other.data.error, 'gauge_reserved');
    assert.equal(g002Other.data.details.reservation.gaugeId, 'G-002');

    await instance.close();

    // Next day inside the reservation window (06:00-10:00 IST); G-004 is now due today.
    instance = await startServer({
      env: { ...env, TOOLROOM_NOW: '2026-11-11T07:00:00+05:30' },
      logger: makeLogger(),
    });
    const nextBase = instance.url;
    const nextDb = instance.runtime.db;
    const supervisorCookie = await loginAs(nextBase, STAFF.ramesh); // backup window operator
    const startAuditId = nextDb.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').get().id;

    const otherInWindow = await call(nextBase, supervisorCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-004', job: 'J-5502' },
    });
    assert.equal(otherInWindow.status, 409);
    assert.equal(otherInWindow.data.error, 'gauge_reserved');

    const wrongJob = await call(nextBase, supervisorCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-004', job: 'J-5501' },
    });
    assert.equal(wrongJob.status, 409);
    assert.equal(wrongJob.data.error, 'reservation_job_mismatch');
    assert.equal(wrongJob.data.details.reservation.job.id, 'J-5502');

    // No job supplied: the reservation's job is applied automatically.
    const claimed = await call(nextBase, supervisorCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-004' },
    });
    assert.equal(claimed.status, 201);
    assert.equal(claimed.data.loan.operator.badgeId, 'B-0102');
    assert.equal(claimed.data.loan.jobId, 'J-5502');
    assert.equal(claimed.data.loan.fulfilledReservationId, reservationBefore.id);
    assert.equal(claimed.data.job.id, 'J-5502');
    assert.equal(claimed.data.reservation.id, reservationBefore.id);
    assert.equal(claimed.data.reservation.status, 'FULFILLED');
    assert.equal(claimed.data.gauge.status, 'ISSUED');
    assert.equal(claimed.data.gauge.calibration.state, 'DUE_TODAY');
    assert.deepEqual(
      claimed.data.warnings.map((warning) => warning.code),
      ['DUE_TODAY'],
    );

    const resAfter = nextDb.prepare('SELECT * FROM reservations WHERE id = ?').get(reservationBefore.id);
    assert.equal(resAfter.status, 'FULFILLED');
    assert.equal(resAfter.closed_by, 2); // Ramesh
    assert.equal(resAfter.closed_at_ms, Date.parse('2026-11-11T07:00:00+05:30'));
    assert.equal(resAfter.close_reason, null);
    assert.equal(resAfter.starts_at_ms, reservationBefore.starts_at_ms);
    assert.equal(resAfter.job_id, 'J-5502');

    const seedAfter = nextDb.prepare('SELECT * FROM loans WHERE id = ?').get(seedLoan.id);
    assert.equal(seedAfter.status, 'CLOSED');
    assert.equal(seedAfter.operator_badge, 'B-0101');
    assert.equal(seedAfter.job_id, 'J-5502');
    assert.equal(seedAfter.issued_at_ms, seedLoan.issued_at_ms);
    assert.equal(seedAfter.origin, 'SEED');

    const openG004 = nextDb
      .prepare("SELECT * FROM loans WHERE item_id = 'G-004' AND status = 'OPEN'")
      .all();
    assert.equal(openG004.length, 1);
    assert.equal(openG004[0].operator_badge, 'B-0102');
    assert.equal(openG004[0].job_id, 'J-5502');
    assert.equal(openG004[0].fulfilled_reservation_id, reservationBefore.id);
    assert.equal(openG004[0].issued_by, 2);

    // Double issue on the next day too.
    const again = await call(nextBase, supervisorCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-004' },
    });
    assert.equal(again.status, 409);
    assert.equal(again.data.error, 'gauge_unavailable');

    const register = await call(nextBase, supervisorCookie, '/api/gauges');
    const g004 = register.data.gauges.find((gauge) => gauge.id === 'G-004');
    assert.equal(g004.status, 'ISSUED');
    assert.equal(g004.openLoan.operator.badgeId, 'B-0102');
    assert.equal(g004.openLoan.jobId, 'J-5502');
    assert.equal(g004.openLoan.fulfilledReservationId, reservationBefore.id);
    assert.equal(g004.activeReservation, null);
    assert.equal(register.data.today, '2026-11-11');

    const newActions = actions(nextDb, startAuditId).map((event) => event.action);
    assert.ok(newActions.includes('GAUGE_ISSUE_REJECTED'));
    assert.ok(newActions.includes('GAUGE_ISSUED'));
    assert.ok(newActions.includes('RESERVATION_FULFILLED'));
    assert.equal(verifyAuditChain(nextDb).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('G-004 damaged return quarantines the gauge and cancels its active reservation', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const db = instance.runtime.db;
    const cookie = await loginAs(base, STAFF.lakshmi);
    const reservationBefore = db
      .prepare("SELECT id, status FROM reservations WHERE gauge_id = 'G-004' AND status = 'ACTIVE'")
      .get();
    const startAuditId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').get().id;

    const returned = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-004', condition: 'damaged', notes: 'Dropped on shop floor' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.data.gauge.status, 'QUARANTINED');
    assert.equal(returned.data.loan.status, 'CLOSED');
    assert.equal(returned.data.loan.condition, 'DAMAGED');
    assert.equal(returned.data.reservationHold, null);
    assert.equal(returned.data.cancelledReservations.length, 1);
    assert.equal(returned.data.cancelledReservations[0].id, reservationBefore.id);
    assert.equal(returned.data.cancelledReservations[0].status, 'CANCELLED');
    assert.equal(returned.data.cancelledReservations[0].closeReason, 'gauge_quarantined_on_return');
    assert.deepEqual(
      returned.data.warnings.map((warning) => warning.code),
      ['DUE_SOON', 'QUARANTINED'],
    );
    assert.match(returned.data.warnings[1].message, /returned damaged and is quarantined/);

    const resAfter = db.prepare('SELECT * FROM reservations WHERE id = ?').get(reservationBefore.id);
    assert.equal(resAfter.status, 'CANCELLED');
    assert.equal(resAfter.close_reason, 'gauge_quarantined_on_return');
    assert.equal(resAfter.closed_by, 1);
    assert.equal(resAfter.closed_at_ms, Date.parse('2026-11-10T09:00:00+05:30'));

    const returnRow = db.prepare('SELECT * FROM gauge_returns ORDER BY id DESC LIMIT 1').get();
    assert.equal(returnRow.condition, 'DAMAGED');
    assert.match(returnRow.notes, /Dropped/);

    const issueQuarantined = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-004' },
    });
    assert.equal(issueQuarantined.status, 409);
    assert.equal(issueQuarantined.data.error, 'gauge_unavailable');
    assert.equal(issueQuarantined.data.details.status, 'QUARANTINED');
    assert.match(issueQuarantined.data.message, /quarantined/);
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-004'").get().status, 'QUARANTINED');

    // The hold is cancelled, not silently reactivated by a later attempt.
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE gauge_id = 'G-004' AND status = 'ACTIVE'").get().n,
      0,
    );

    const doubleReturn = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-004', condition: 'INTACT' },
    });
    assert.equal(doubleReturn.status, 409);
    assert.equal(doubleReturn.data.error, 'no_open_loan');

    const newEvents = actions(db, startAuditId);
    assert.deepEqual(
      newEvents.map((event) => event.action),
      ['GAUGE_RETURNED', 'RESERVATION_CANCELLED', 'GAUGE_ISSUE_REJECTED', 'GAUGE_RETURN_REJECTED'],
    );
    const returnPayload = JSON.parse(newEvents[0].payload_json);
    assert.equal(returnPayload.gaugeId, 'G-004');
    assert.equal(returnPayload.condition, 'DAMAGED');
    assert.equal(returnPayload.gaugeStatusAfter, 'QUARANTINED');
    assert.deepEqual(returnPayload.reservationIdsCancelled, [reservationBefore.id]);
    assert.equal(newEvents[1].actor_label, 'lakshmi');
    assert.equal(verifyAuditChain(db).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two simultaneous issue requests for G-005 create exactly one loan', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const db = instance.runtime.db;
    const cookie = await loginAs(base, STAFF.lakshmi);
    const startAuditId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').get().id;

    const attempt = () =>
      call(base, cookie, '/api/gauges/issue', {
        method: 'POST',
        body: { operator: 'B-0101', code: 'G-005', job: 'J-5503' },
      });
    const [first, second] = await Promise.all([attempt(), attempt()]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const winner = first.status === 201 ? first : second;
    const loser = first.status === 201 ? second : first;
    assert.equal(winner.data.gauge.id, 'G-005');
    assert.equal(winner.data.loan.operator.badgeId, 'B-0101');
    assert.equal(winner.data.loan.jobId, 'J-5503');
    assert.equal(winner.data.gauge.calibration.state, 'OK');
    assert.deepEqual(winner.data.warnings, []);
    assert.equal(loser.data.error, 'gauge_unavailable');
    assert.equal(loser.data.details.openLoan.id, winner.data.loan.id);

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM loans WHERE item_id = 'G-005'").get().n, 1);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM loans WHERE item_id = 'G-005' AND status = 'OPEN'").get().n,
      1,
    );
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-005'").get().status, 'ISSUED');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gauge_returns WHERE loan_id = ?").get(winner.data.loan.id).n, 0);

    const newEvents = actions(db, startAuditId).map((event) => event.action);
    assert.deepEqual(newEvents, ['GAUGE_ISSUED', 'GAUGE_ISSUE_REJECTED']);

    // Supervisor can return it (Ramesh is the backup window operator).
    const supervisorCookie = await loginAs(base, STAFF.ramesh);
    const returned = await call(base, supervisorCookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'HG0150', condition: 'INTACT' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.data.gauge.id, 'G-005');
    assert.equal(returned.data.gauge.status, 'IN_TOOL_ROOM');
    assert.equal(returned.data.loan.id, winner.data.loan.id);
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-005'").get().status, 'IN_TOOL_ROOM');
    assert.equal(verifyAuditChain(db).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('quality can view gauges but is forbidden from lookup, issue and return; anonymous gets 401', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const db = instance.runtime.db;
    const qualityCookie = await loginAs(base, STAFF.devraj);
    const keeperCookie = await loginAs(base, STAFF.lakshmi);

    const view = await call(base, qualityCookie, '/api/gauges');
    assert.equal(view.status, 200);
    assert.equal(view.data.gauges.length, 6);

    const lookup = await call(base, qualityCookie, '/api/operators?query=Ravi');
    assert.equal(lookup.status, 403);
    assert.equal(lookup.data.error, 'forbidden');

    const issue = await call(base, qualityCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-005' },
    });
    assert.equal(issue.status, 403);
    assert.equal(issue.data.error, 'forbidden');

    const ret = await call(base, qualityCookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-001', condition: 'INTACT' },
    });
    assert.equal(ret.status, 403);
    assert.equal(ret.data.error, 'forbidden');

    // Forbidden attempts changed nothing.
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-005'").get().status, 'IN_TOOL_ROOM');
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-001'").get().status, 'ISSUED');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gauge_returns").get().n, 0);

    // Anonymous requests are rejected on every gauge route.
    assert.equal((await call(base, null, '/api/gauges')).status, 401);
    assert.equal((await call(base, null, '/api/operators')).status, 401);
    assert.equal(
      (await call(base, null, '/api/gauges/issue', { method: 'POST', body: { operator: 'Ravi', code: 'G-005' } })).status,
      401,
    );

    // Keeper and supervisor share window powers (tested separately and together in other tests).
    const issued = await call(base, keeperCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Meena', code: 'G-005' },
    });
    assert.equal(issued.status, 201);
    assert.equal(issued.data.loan.operator.badgeId, 'B-0102');

    const issueBeforeLogout = await call(base, keeperCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-002' },
    });
    assert.equal(issueBeforeLogout.status, 409); // reserved, but authenticated

    await call(base, keeperCookie, '/api/auth/logout', { method: 'POST' });
    const afterLogout = await call(base, keeperCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-002' },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('G-003 due-today becomes expired at 00:00 IST the next day', async () => {
  const { dir, env } = tempEnv();
  let instance = await startServer({ env, logger: makeLogger() });

  try {
    const base = instance.url;
    const cookie = await loginAs(base, STAFF.lakshmi);
    const returned = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-003', condition: 'INTACT' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.data.gauge.status, 'IN_TOOL_ROOM');
    await instance.close();

    // Exactly midnight IST at the start of 2026-11-11.
    instance = await startServer({
      env: { ...env, TOOLROOM_NOW: '2026-11-11T00:00:00+05:30' },
      logger: makeLogger(),
    });
    const nextBase = instance.url;
    const db = instance.runtime.db;
    assert.equal(instance.runtime.clock.today(), '2026-11-11');
    const nextCookie = await loginAs(nextBase, STAFF.lakshmi);
    const startAuditId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').get().id;

    const issue = await call(nextBase, nextCookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-003' },
    });
    assert.equal(issue.status, 409);
    assert.equal(issue.data.error, 'gauge_expired');
    assert.equal(issue.data.details.gaugeId, 'G-003');
    assert.equal(issue.data.details.calibratedUntil, '2026-11-10');
    assert.equal(issue.data.details.calibration.state, 'EXPIRED');
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-003'").get().status, 'IN_TOOL_ROOM');
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM loans WHERE item_id = 'G-003' AND status = 'OPEN'").get().n,
      0,
    );
    const newEvents = actions(db, startAuditId);
    assert.deepEqual(newEvents.map((event) => event.action), ['GAUGE_ISSUE_REJECTED']);
    assert.equal(verifyAuditChain(db).ok, true);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gauge issue/return request validation rejects bad conditions, bodies and missing loans', async () => {
  const { dir, env } = tempEnv();
  const instance = await startServer({ env, logger: makeLogger() });
  const base = instance.url;

  try {
    const cookie = await loginAs(base, STAFF.lakshmi);
    const noLoan = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-002', condition: 'INTACT' },
    });
    assert.equal(noLoan.status, 409);
    assert.equal(noLoan.data.error, 'no_open_loan');

    const badCondition = await call(base, cookie, '/api/gauges/return', {
      method: 'POST',
      body: { code: 'G-001', condition: 'LOST' },
    });
    assert.equal(badCondition.status, 400);
    assert.equal(badCondition.data.error, 'invalid_condition');

    const missingGauge = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-999' },
    });
    assert.equal(missingGauge.status, 404);
    assert.equal(missingGauge.data.error, 'gauge_not_found');

    const missingOperator = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Nobody', code: 'G-005' },
    });
    assert.equal(missingOperator.status, 404);
    assert.equal(missingOperator.data.error, 'operator_not_found');

    const missingJob = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi', code: 'G-005', job: 'J-9999' },
    });
    assert.equal(missingJob.status, 404);
    assert.equal(missingJob.data.error, 'job_not_found');

    const badBody = await call(base, cookie, '/api/gauges/issue', {
      method: 'POST',
      body: { operator: 'Ravi' },
    });
    assert.equal(badBody.status, 400);
    assert.equal(badBody.data.error, 'invalid_request');

    const wrongMethod = await call(base, cookie, '/api/gauges/issue');
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'POST');

    // Nothing in the seed changed as a result of validation failures.
    const db = instance.runtime.db;
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-005'").get().status, 'IN_TOOL_ROOM');
    assert.equal(db.prepare("SELECT status FROM gauges WHERE id = 'G-002'").get().status, 'IN_TOOL_ROOM');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM gauge_returns').get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM loans WHERE origin = 'SEED' AND status = 'OPEN'").get().n, 4);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
