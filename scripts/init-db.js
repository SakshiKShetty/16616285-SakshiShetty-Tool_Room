import { verifyPin } from '../src/auth/pin.js';
import { createClock, toIstIso } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { initializeDatabase } from '../src/db/init.js';
import {
  EXPECTED_SEED_COUNTS,
  SEED_VERSION,
  getSeedCounts,
} from '../src/db/seed.js';

const DEMO_PINS = Object.freeze({
  lakshmi: '1111',
  ramesh: '3333',
  devraj: '4444',
});

function fmt(ms) {
  return ms === null || ms === undefined ? '-' : toIstIso(new Date(ms));
}

function printSnapshot(db) {
  const users = db
    .prepare('SELECT username, display_name, role, active, pin_hash FROM users ORDER BY id')
    .all();
  console.log(
    `  users: ${users
      .map((user) => `${user.username}=${user.role}${user.active ? '' : ' (inactive)'}`)
      .join(' | ')}`,
  );
  const pinsOk = users.every((user) => verifyPin(DEMO_PINS[user.username] ?? '', user.pin_hash));
  console.log(`  staff PIN hashes verify against demo PINs: ${pinsOk ? 'OK' : 'FAILED'}`);

  const operators = db
    .prepare('SELECT badge_id, name, active, exit_date FROM operators ORDER BY badge_id')
    .all();
  console.log(
    `  operators: ${operators
      .map(
        (operator) =>
          `${operator.badge_id} ${operator.name} ${operator.active ? 'active' : `inactive since ${operator.exit_date}`}`,
      )
      .join(' | ')}`,
  );

  const jobs = db.prepare('SELECT id, machine, part_no FROM jobs ORDER BY id').all();
  console.log(
    `  jobs: ${jobs.map((job) => `${job.id} (${job.machine}, ${job.part_no})`).join(' | ')}`,
  );

  const gauges = db
    .prepare('SELECT id, serial, calibrated_until, status FROM gauges ORDER BY id')
    .all();
  console.log(
    `  gauges: ${gauges
      .map((gauge) => `${gauge.id}/${gauge.serial} ${gauge.status} cal=${gauge.calibrated_until}`)
      .join(' | ')}`,
  );

  const tools = db.prepare('SELECT id, on_hand, min_qty FROM tools ORDER BY id').all();
  console.log(
    `  tools: ${tools.map((tool) => `${tool.id} on_hand=${tool.on_hand} min=${tool.min_qty}`).join(' | ')}`,
  );

  const loans = db
    .prepare(
      `SELECT id, kind, item_id, operator_badge, job_id, qty_issued, qty_open, status, issued_at_ms
       FROM loans ORDER BY id`,
    )
    .all();
  console.log(
    `  loans: ${loans
      .map(
        (loan) =>
          `#${loan.id} ${loan.item_id} qty=${loan.qty_open}/${loan.qty_issued} -> ${loan.operator_badge} job=${loan.job_id ?? 'none'} out=${fmt(loan.issued_at_ms)} ${loan.status}`,
      )
      .join(' | ')}`,
  );

  const reservations = db
    .prepare(
      `SELECT id, gauge_id, for_operator, job_id, starts_at_ms, ends_at_ms, status
       FROM reservations ORDER BY id`,
    )
    .all();
  console.log(
    `  reservations: ${reservations
      .map(
        (reservation) =>
          `#${reservation.id} ${reservation.gauge_id} for=${reservation.for_operator} job=${reservation.job_id} ${fmt(reservation.starts_at_ms)}..${fmt(reservation.ends_at_ms)} ${reservation.status}`,
      )
      .join(' | ')}`,
  );

  const calibrations = db
    .prepare('SELECT id, gauge_id, sent_at_ms, result, notes FROM calibration_records ORDER BY id')
    .all();
  console.log(
    `  calibration: ${calibrations
      .map(
        (record) =>
          `#${record.id} ${record.gauge_id} sent=${fmt(record.sent_at_ms)} result=${record.result ?? 'OPEN'}`,
      )
      .join(' | ')}`,
  );

  return { users, pinsOk, operators, jobs, gauges, tools, loans, reservations, calibrations };
}

function main() {
  const config = loadConfig();
  const clock = createClock(config.now);
  const db = openDatabase(config.dbPath);

  try {
    const result = initializeDatabase(db, { clock });
    const counts = getSeedCounts(db);
    const snapshot = printSnapshot(db);

    console.log('');
    console.log(`Database: ${config.dbPath}`);
    console.log(
      `Schema: v${result.migration.schemaVersion} (${result.migration.applied ? 'applied now' : 'already present'})`,
    );
    console.log(
      `Seed: v${result.seed.seedVersion} (${result.seed.seeded ? 'applied now' : 'already present — not reseeded'})`,
    );
    console.log(
      `Counts: ${Object.entries(counts)
        .map(([key, value]) => `${key}=${value}`)
        .join(' ')}`,
    );
    console.log(
      `Audit chain: ${result.auditChain.ok ? 'OK' : 'FAILED'} (${result.auditChain.count} events, checked ${result.auditChain.checked})`,
    );
    console.log(`Business clock: ${clock.mode} ${clock.nowIso()} (today ${clock.today()})`);

    const countMismatches = Object.entries(EXPECTED_SEED_COUNTS).filter(
      ([key, expected]) => counts[key] !== expected,
    );
    const countsOk = countMismatches.length === 0;
    const ok = result.auditChain.ok && countsOk && snapshot.pinsOk;

    console.log(
      `Verification: ${ok ? 'PASS' : 'FAIL'} (seed v${SEED_VERSION} expected counts ${countsOk ? 'match' : 'MISMATCH'}, PIN hashes ${snapshot.pinsOk ? 'ok' : 'bad'}, audit chain ${result.auditChain.ok ? 'ok' : 'bad'})`,
    );

    if (!ok) process.exitCode = 1;
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  console.error(`[toolroom] database initialization failed: ${error.message}`);
  process.exitCode = 1;
}
