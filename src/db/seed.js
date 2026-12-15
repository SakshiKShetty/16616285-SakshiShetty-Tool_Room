import { hashPin } from '../auth/pin.js';
import { createClock } from '../clock.js';
import { appendAuditEvent, verifyAuditChain } from './audit.js';
import { withImmediateTransaction } from './connection.js';

export const SEED_VERSION = '1';

export const EXPECTED_SEED_COUNTS = Object.freeze({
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
});

function msFromIso(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid seed timestamp: ${iso}`);
  return ms;
}

const SEED_TIMES = Object.freeze({
  g003Out: msFromIso('2026-11-04T06:15:00+05:30'),
  g007Sent: msFromIso('2026-11-05T09:00:00+05:30'), // brief gives date only (Nov 5); 09:00 IST assumed
  g001Out: msFromIso('2026-11-07T14:10:00+05:30'),
  g004Out: msFromIso('2026-11-10T06:30:00+05:30'),
  t101Out: msFromIso('2026-11-10T07:00:00+05:30'),
  g002ReservationFrom: msFromIso('2026-11-11T06:00:00+05:30'),
  g002ReservationTo: msFromIso('2026-11-11T14:00:00+05:30'),
  g004ReservationFrom: msFromIso('2026-11-11T06:00:00+05:30'),
  g004ReservationTo: msFromIso('2026-11-11T10:00:00+05:30'),
});

const SEED_USERS = Object.freeze([
  { username: 'lakshmi', displayName: 'Lakshmi', role: 'keeper', pin: '1111' },
  { username: 'ramesh', displayName: 'Ramesh', role: 'supervisor', pin: '3333' },
  { username: 'devraj', displayName: 'Devraj', role: 'quality', pin: '4444' },
]);

const SEED_OPERATORS = Object.freeze([
  { badgeId: 'B-0101', name: 'Ravi', active: 1, exitDate: null },
  { badgeId: 'B-0102', name: 'Meena', active: 1, exitDate: null },
  { badgeId: 'B-0103', name: 'Karthik', active: 0, exitDate: '2026-10-10' },
]);

const SEED_JOBS = Object.freeze([
  { id: 'J-5501', machine: 'M05', partNo: 'PN-20417' },
  { id: 'J-5502', machine: 'M09', partNo: 'PN-20533' },
  { id: 'J-5503', machine: 'M17', partNo: 'PN-20417' },
]);

const SEED_GAUGES = Object.freeze([
  {
    id: 'G-001',
    description: 'Vernier caliper 0–150 mm',
    serial: 'VC-2231',
    calibratedUntil: '2026-11-08',
    status: 'ISSUED',
  },
  {
    id: 'G-002',
    description: 'Micrometer 0–25 mm',
    serial: 'MM-0412',
    calibratedUntil: '2026-11-28',
    status: 'IN_TOOL_ROOM',
    reserved: true,
  },
  {
    id: 'G-003',
    description: 'Micrometer 25–50 mm',
    serial: 'MM-0413',
    calibratedUntil: '2026-11-10',
    status: 'ISSUED',
  },
  {
    id: 'G-004',
    description: 'Bore gauge 18–35 mm',
    serial: 'BG-0077',
    calibratedUntil: '2026-11-11',
    status: 'ISSUED',
    reserved: true,
  },
  {
    id: 'G-005',
    description: 'Height gauge 300 mm',
    serial: 'HG-0150',
    calibratedUntil: '2026-12-20',
    status: 'IN_TOOL_ROOM',
  },
  {
    id: 'G-007',
    description: 'Dial indicator 0.01 mm',
    serial: 'DI-0932',
    calibratedUntil: '2026-12-05',
    status: 'OUT_FOR_CALIBRATION',
  },
]);

// T-101: brief stock 12 less 2 open issued = 10 on hand (ASSUMPTIONS A-08).
// T-104: its earlier issued-and-returned unit is already included in on-hand 3;
// the brief gives no timestamps, so no dated closed loan is fabricated.
const SEED_TOOLS = Object.freeze([
  { id: 'T-101', description: 'Carbide drill 8.0 mm', unit: 'pcs', onHand: 10, minQty: 4 },
  { id: 'T-102', description: 'End mill 10 mm, 4 flute', unit: 'pcs', onHand: 6, minQty: 3 },
  { id: 'T-103', description: 'Insert CNMG 120408 (pcs)', unit: 'pcs', onHand: 40, minQty: 20 },
  { id: 'T-104', description: 'Tap M10 x 1.5', unit: 'pcs', onHand: 3, minQty: 2 },
]);

const SEED_LOANS = Object.freeze([
  {
    key: 'G001',
    kind: 'GAUGE',
    itemId: 'G-001',
    operator: 'B-0102',
    jobId: null,
    qtyIssued: 1,
    issuedAtMs: SEED_TIMES.g001Out,
    issuedAtIso: '2026-11-07T14:10:00+05:30',
    briefBackQty: null,
  },
  {
    key: 'G003',
    kind: 'GAUGE',
    itemId: 'G-003',
    operator: 'B-0103',
    jobId: null,
    qtyIssued: 1,
    issuedAtMs: SEED_TIMES.g003Out,
    issuedAtIso: '2026-11-04T06:15:00+05:30',
    briefBackQty: null,
  },
  {
    key: 'G004',
    kind: 'GAUGE',
    itemId: 'G-004',
    operator: 'B-0101',
    jobId: 'J-5502',
    qtyIssued: 1,
    issuedAtMs: SEED_TIMES.g004Out,
    issuedAtIso: '2026-11-10T06:30:00+05:30',
    briefBackQty: null,
  },
  {
    key: 'T101',
    kind: 'TOOL',
    itemId: 'T-101',
    operator: 'B-0101',
    jobId: 'J-5501',
    qtyIssued: 2,
    issuedAtMs: SEED_TIMES.t101Out,
    issuedAtIso: '2026-11-10T07:00:00+05:30',
    briefBackQty: 0,
  },
]);

const SEED_RESERVATIONS = Object.freeze([
  {
    key: 'G002',
    gaugeId: 'G-002',
    forOperator: 'B-0102',
    jobId: 'J-5503',
    startsAtMs: SEED_TIMES.g002ReservationFrom,
    endsAtMs: SEED_TIMES.g002ReservationTo,
    fromIso: '2026-11-11T06:00:00+05:30',
    toIso: '2026-11-11T14:00:00+05:30',
  },
  {
    key: 'G004',
    gaugeId: 'G-004',
    forOperator: 'B-0102',
    jobId: 'J-5502',
    startsAtMs: SEED_TIMES.g004ReservationFrom,
    endsAtMs: SEED_TIMES.g004ReservationTo,
    fromIso: '2026-11-11T06:00:00+05:30',
    toIso: '2026-11-11T10:00:00+05:30',
  },
]);

function scalar(db, sql) {
  return Number(db.prepare(sql).get().n);
}

export function getSeedCounts(db) {
  return {
    users: scalar(db, 'SELECT COUNT(*) AS n FROM users'),
    operators: scalar(db, 'SELECT COUNT(*) AS n FROM operators'),
    jobs: scalar(db, 'SELECT COUNT(*) AS n FROM jobs'),
    gauges: scalar(db, 'SELECT COUNT(*) AS n FROM gauges'),
    tools: scalar(db, 'SELECT COUNT(*) AS n FROM tools'),
    loans: scalar(db, 'SELECT COUNT(*) AS n FROM loans'),
    openLoans: scalar(db, "SELECT COUNT(*) AS n FROM loans WHERE status = 'OPEN'"),
    reservations: scalar(db, 'SELECT COUNT(*) AS n FROM reservations'),
    activeReservations: scalar(db, "SELECT COUNT(*) AS n FROM reservations WHERE status = 'ACTIVE'"),
    calibrationRecords: scalar(db, 'SELECT COUNT(*) AS n FROM calibration_records'),
    explanations: scalar(db, 'SELECT COUNT(*) AS n FROM explanations'),
    seedAuditEvents: scalar(
      db,
      "SELECT COUNT(*) AS n FROM audit_events WHERE actor_label = 'SYSTEM_SEED'",
    ),
    auditEvents: scalar(db, 'SELECT COUNT(*) AS n FROM audit_events'),
  };
}

function readSeedMarker(db) {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get();
  return row ? row.value : null;
}

function assertTablesEmpty(db) {
  const tables = ['users', 'operators', 'jobs', 'gauges', 'tools', 'loans', 'reservations', 'audit_events'];
  for (const table of tables) {
    const row = db.prepare(`SELECT 1 AS present FROM ${table} LIMIT 1`).get();
    if (row) {
      throw new Error(
        `Refusing to seed: table "${table}" already contains data but no seed marker exists. Restore a clean database or inspect it manually.`,
      );
    }
  }
}

function assertSeedCounts(actual) {
  for (const [key, expected] of Object.entries(EXPECTED_SEED_COUNTS)) {
    if (actual[key] !== expected) {
      throw new Error(`Seed verification failed: ${key} expected ${expected}, got ${actual[key]}`);
    }
  }
}

/**
 * Seed the sample data once. The seed marker (`app_meta.seed_version`) is
 * written in the same transaction as the rows, so restarts and power cuts
 * cannot leave a half-seed or seed twice.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ clock?: ReturnType<typeof createClock>, pinHasher?: (pin: string) => string }} [options]
 */
export function seedDatabase(db, options = {}) {
  const existingVersion = readSeedMarker(db);
  if (existingVersion !== null) {
    return {
      seeded: false,
      seedVersion: existingVersion,
      counts: getSeedCounts(db),
    };
  }

  const clock = options.clock ?? createClock();
  const pinHasher = options.pinHasher ?? hashPin;
  const seedAtMs = clock.nowMs();

  return withImmediateTransaction(db, () => {
    // Re-check inside the write lock in case another process raced us.
    const versionInTx = readSeedMarker(db);
    if (versionInTx !== null) {
      return { seeded: false, seedVersion: versionInTx, counts: getSeedCounts(db) };
    }
    assertTablesEmpty(db);

    // --- Staff, operators, jobs -------------------------------------------
    const insertUser = db.prepare(
      `INSERT INTO users (username, display_name, role, pin_hash, active, created_at_ms)
       VALUES (?, ?, ?, ?, 1, ?)`,
    );
    for (const user of SEED_USERS) {
      insertUser.run(user.username, user.displayName, user.role, pinHasher(user.pin), seedAtMs);
    }

    const insertOperator = db.prepare(
      'INSERT INTO operators (badge_id, name, active, exit_date) VALUES (?, ?, ?, ?)',
    );
    for (const operator of SEED_OPERATORS) {
      insertOperator.run(operator.badgeId, operator.name, operator.active, operator.exitDate);
    }

    const insertJob = db.prepare('INSERT INTO jobs (id, machine, part_no) VALUES (?, ?, ?)');
    for (const job of SEED_JOBS) {
      insertJob.run(job.id, job.machine, job.partNo);
    }

    // --- Inventory ---------------------------------------------------------
    const insertGauge = db.prepare(
      `INSERT INTO gauges (id, description, serial, calibrated_until, status)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const gauge of SEED_GAUGES) {
      insertGauge.run(gauge.id, gauge.description, gauge.serial, gauge.calibratedUntil, gauge.status);
    }

    const insertTool = db.prepare(
      'INSERT INTO tools (id, description, unit, on_hand, min_qty) VALUES (?, ?, ?, ?, ?)',
    );
    for (const tool of SEED_TOOLS) {
      insertTool.run(tool.id, tool.description, tool.unit, tool.onHand, tool.minQty);
    }

    // --- Reservations (imported without a named staff creator) ------------
    const insertReservation = db.prepare(
      `INSERT INTO reservations
         (gauge_id, for_operator, job_id, starts_at_ms, ends_at_ms, status,
          origin, created_by, created_at_ms)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'SEED', NULL, ?)`,
    );
    const reservationIds = {};
    for (const reservation of SEED_RESERVATIONS) {
      const result = insertReservation.run(
        reservation.gaugeId,
        reservation.forOperator,
        reservation.jobId,
        reservation.startsAtMs,
        reservation.endsAtMs,
        seedAtMs,
      );
      reservationIds[reservation.key] = Number(result.lastInsertRowid);
    }

    // --- Existing open loans (imported without a named staff issuer) ------
    const insertLoan = db.prepare(
      `INSERT INTO loans
         (kind, item_id, operator_badge, job_id, qty_issued, qty_open, status,
          issued_at_ms, origin, issued_by, fulfilled_reservation_id, closed_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, 'SEED', NULL, NULL, NULL)`,
    );
    const loanIds = {};
    for (const loan of SEED_LOANS) {
      const result = insertLoan.run(
        loan.kind,
        loan.itemId,
        loan.operator,
        loan.jobId,
        loan.qtyIssued,
        loan.qtyIssued,
        loan.issuedAtMs,
      );
      loanIds[loan.key] = Number(result.lastInsertRowid);
    }

    // --- Append-only audit chain, in historical (chronological) order ------
    const loanByKey = new Map(SEED_LOANS.map((loan) => [loan.key, loan]));

    function appendSeedLoanEvent(key) {
      const loan = loanByKey.get(key);
      appendAuditEvent(db, {
        occurredAtMs: loan.issuedAtMs,
        actorLabel: 'SYSTEM_SEED',
        action: 'SEED_LOAN_IMPORTED',
        entityType: 'loan',
        entityId: String(loanIds[key]),
        payload: {
          loanId: loanIds[key],
          kind: loan.kind,
          item: loan.itemId,
          operator: loan.operator,
          job: loan.jobId,
          qtyIssued: loan.qtyIssued,
          qtyOpen: loan.qtyIssued,
          out: loan.issuedAtIso,
          back: null,
          backQty: loan.briefBackQty,
          source: 'candidate_brief',
        },
      });
    }

    // 2026-11-04 06:15 IST — G-003 issued to B-0103.
    appendSeedLoanEvent('G003');

    // 2026-11-05 (date only) — G-007 sent for calibration.
    const calibrationSentEvent = appendAuditEvent(db, {
      occurredAtMs: SEED_TIMES.g007Sent,
      actorLabel: 'SYSTEM_SEED',
      action: 'SEED_CALIBRATION_SENT_IMPORTED',
      entityType: 'gauge',
      entityId: 'G-007',
      payload: {
        item: 'G-007',
        sentAt: '2026-11-05T09:00:00+05:30',
        sentDateInBrief: '2026-11-05',
        timeAssumption: 'Date-only in brief; recorded at 09:00 IST for storage.',
        statusBefore: 'IN_TOOL_ROOM',
        statusAfter: 'OUT_FOR_CALIBRATION',
        source: 'candidate_brief',
      },
    });

    // The calibration row references its audit event, which must already exist.
    db.prepare(
      `INSERT INTO calibration_records
         (gauge_id, origin, sent_at_ms, sent_by, returned_at_ms, result,
          result_recorded_by, result_event_id, new_calibrated_until, notes, sent_event_id)
       VALUES ('G-007', 'SEED', ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(
      SEED_TIMES.g007Sent,
      'Sent out for calibration on 2026-11-05 as given in the brief. Date-only; 09:00 IST assumed for storage. Sent-by not specified.',
      calibrationSentEvent.id,
    );

    // 2026-11-07 14:10 IST — G-001 issued to B-0102.
    appendSeedLoanEvent('G001');
    // 2026-11-10 06:30 IST — G-004 issued to B-0101 on J-5502.
    appendSeedLoanEvent('G004');
    // 2026-11-10 07:00 IST — T-101, qty 2, issued to B-0101 on J-5501.
    appendSeedLoanEvent('T101');

    for (const reservation of SEED_RESERVATIONS) {
      appendAuditEvent(db, {
        occurredAtMs: seedAtMs,
        actorLabel: 'SYSTEM_SEED',
        action: 'SEED_RESERVATION_IMPORTED',
        entityType: 'reservation',
        entityId: String(reservationIds[reservation.key]),
        payload: {
          reservationId: reservationIds[reservation.key],
          item: reservation.gaugeId,
          for: reservation.forOperator,
          job: reservation.jobId,
          from: reservation.fromIso,
          to: reservation.toIso,
          status: 'ACTIVE',
          source: 'candidate_brief',
        },
      });
    }

    appendAuditEvent(db, {
      occurredAtMs: seedAtMs,
      actorLabel: 'SYSTEM_SEED',
      action: 'SEED_COMPLETED',
      entityType: 'database',
      entityId: `seed-v${SEED_VERSION}`,
      payload: {
        seedVersion: SEED_VERSION,
        source: 'Q3 Tool Room Candidate Brief',
        seededAtMs: seedAtMs,
        clock: { mode: clock.mode, setting: clock.setting },
        counts: { ...EXPECTED_SEED_COUNTS },
        notes: [
          'T-101: brief Stock 12 is opening stock before the 2 open issues; on_hand is 10 and 2 remain outstanding.',
          'T-104: one earlier unit was issued and returned (GOOD), already included in on_hand 3; no timestamps were given so no dated closed loan row was fabricated.',
          'G-007: sent date is date-only (2026-11-05) in the brief; 09:00 IST was assumed for storage.',
          'Historical issuers and reservation creators were not specified in the brief; rows use origin=SEED with no staff actor and audit actor SYSTEM_SEED.',
          'G-006 is absent in the brief and was not added; identifiers were not renumbered.',
          'The open loan for G-003 to inactive B-0103 after 2026-10-10 and the job-less loans are preserved as supplied.',
        ],
      },
    });

    // Verify before committing; any mismatch rolls the whole seed back.
    const counts = getSeedCounts(db);
    assertSeedCounts(counts);
    const chain = verifyAuditChain(db);
    if (!chain.ok) {
      throw new Error(`Seed audit chain verification failed at event ${chain.brokenAtId}: ${chain.reason}`);
    }

    const setMeta = db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)');
    setMeta.run('seed_version', SEED_VERSION);
    setMeta.run('seed_source', 'Q3 Tool Room Candidate Brief');
    setMeta.run('seed_clock_mode', clock.mode);
    setMeta.run('seed_clock_setting', clock.setting);
    setMeta.run('seed_completed_at_ms', String(seedAtMs));

    return { seeded: true, seedVersion: SEED_VERSION, counts, auditChain: chain };
  });
}
