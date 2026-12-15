import { toIstIso } from '../clock.js';
import { appendAuditEvent } from '../db/audit.js';
import { withImmediateTransaction } from '../db/connection.js';
import { calibrationState } from './calibration.js';
import {
  jobSummary,
  operatorSummary,
  resolveGauge,
  resolveJob,
  resolveOperator,
} from './codes.js';

const MAX_QUERY_LENGTH = 64;
const MAX_NOTE_LENGTH = 500;
export const RETURN_CONDITIONS = Object.freeze(['INTACT', 'DAMAGED']);

function iso(ms) {
  return toIstIso(new Date(ms));
}

function cleanInput(value, maxLength = MAX_QUERY_LENGTH) {
  const text = String(value ?? '').trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function cleanNotes(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return null;
  return text.length > MAX_NOTE_LENGTH ? text.slice(0, MAX_NOTE_LENGTH) : text;
}

const OPEN_LOAN_SELECT = `
  SELECT l.id, l.item_id, l.operator_badge, l.job_id, l.qty_issued, l.qty_open, l.status,
         l.issued_at_ms, l.origin, l.issued_by, l.fulfilled_reservation_id,
         o.name AS operator_name, o.active AS operator_active, o.exit_date AS operator_exit_date
  FROM loans l
  JOIN operators o ON o.badge_id = l.operator_badge
  WHERE l.kind = 'GAUGE' AND l.item_id = ? AND l.status = 'OPEN'
  LIMIT 1
`;

const RESERVATION_SELECT = `
  SELECT r.id, r.gauge_id, r.for_operator, r.job_id, r.starts_at_ms, r.ends_at_ms, r.status,
         r.created_by, r.created_at_ms, r.closed_by, r.closed_at_ms, r.close_reason,
         o.name AS operator_name, o.active AS operator_active, o.exit_date AS operator_exit_date,
         j.machine AS job_machine, j.part_no AS job_part_no
  FROM reservations r
  JOIN operators o ON o.badge_id = r.for_operator
  JOIN jobs j ON j.id = r.job_id
`;

function getOpenLoanForGauge(db, gaugeId) {
  return db.prepare(OPEN_LOAN_SELECT).get(gaugeId) ?? null;
}

function getReservationById(db, reservationId) {
  return db.prepare(`${RESERVATION_SELECT} WHERE r.id = ?`).get(reservationId) ?? null;
}

function activeReservationRows(db, gaugeId, nowMs) {
  return db
    .prepare(
      `${RESERVATION_SELECT}
       WHERE r.gauge_id = ? AND r.status = 'ACTIVE' AND r.ends_at_ms > ?
       ORDER BY r.ends_at_ms ASC, r.id ASC`,
    )
    .all(gaugeId, nowMs);
}

function loanSummary(loan, calibration) {
  return {
    id: loan.id,
    gaugeId: loan.item_id,
    operator: {
      badgeId: loan.operator_badge,
      name: loan.operator_name,
      active: loan.operator_active === 1,
      exitDate: loan.operator_exit_date ?? null,
    },
    jobId: loan.job_id ?? null,
    issuedAt: iso(loan.issued_at_ms),
    issuedAtMs: loan.issued_at_ms,
    overdueCalibrationWhileOut: calibration.expired,
    fulfilledReservationId: loan.fulfilled_reservation_id ?? null,
    origin: loan.origin,
  };
}

function reservationSummary(row, nowMs) {
  return {
    id: row.id,
    gaugeId: row.gauge_id,
    forOperator: {
      badgeId: row.for_operator,
      name: row.operator_name,
      active: row.operator_active === 1,
      exitDate: row.operator_exit_date ?? null,
    },
    job: {
      id: row.job_id,
      machine: row.job_machine,
      partNo: row.job_part_no,
    },
    startsAt: iso(row.starts_at_ms),
    endsAt: iso(row.ends_at_ms),
    startsAtMs: row.starts_at_ms,
    endsAtMs: row.ends_at_ms,
    inWindow: row.starts_at_ms <= nowMs && nowMs < row.ends_at_ms,
    status: row.status,
    closeReason: row.close_reason ?? null,
  };
}

function gaugeSummary(gauge, calibration, openLoan, activeReservation, nowMs) {
  return {
    id: gauge.id,
    description: gauge.description,
    serial: gauge.serial,
    calibratedUntil: gauge.calibrated_until,
    status: gauge.status,
    calibration,
    openLoan: openLoan ? loanSummary(openLoan, calibration) : null,
    activeReservation: activeReservation ? reservationSummary(activeReservation, nowMs) : null,
  };
}

function getJobById(db, jobId) {
  const row = db.prepare('SELECT id, machine, part_no FROM jobs WHERE id = ?').get(jobId);
  return row ? jobSummary(row) : null;
}

/**
 * Lazily expire reservations whose end instant has passed. Called inside a
 * write transaction before any reservation-dependent decision, so a power cut
 * or closed page never leaves a stale hold blocking the crib.
 */
function expireStaleReservations(db, nowMs, gaugeId) {
  const rows = db
    .prepare(
      `${RESERVATION_SELECT}
       WHERE r.status = 'ACTIVE' AND r.ends_at_ms <= ? AND r.gauge_id = ?
       ORDER BY r.id ASC`,
    )
    .all(nowMs, gaugeId);

  for (const row of rows) {
    const update = db
      .prepare(
        `UPDATE reservations
         SET status = 'EXPIRED', closed_at_ms = ?, close_reason = 'window_elapsed'
         WHERE id = ? AND status = 'ACTIVE'`,
      )
      .run(nowMs, row.id);
    if (update.changes === 1) {
      appendAuditEvent(db, {
        occurredAtMs: nowMs,
        actorUserId: null,
        actorLabel: 'SYSTEM',
        action: 'RESERVATION_EXPIRED',
        entityType: 'reservation',
        entityId: String(row.id),
        payload: {
          reservationId: row.id,
          gaugeId: row.gauge_id,
          forOperator: row.for_operator,
          jobId: row.job_id,
          reason: 'window_elapsed',
          startsAtMs: row.starts_at_ms,
          endsAtMs: row.ends_at_ms,
        },
      });
    }
  }
  return rows;
}

/**
 * List gauges with calibration flags, any open loan and any active reservation.
 * All three staff roles may view this (server route uses view.operations).
 */
export function listGauges(db, clock) {
  const nowMs = clock.nowMs();
  const today = clock.today();
  const gauges = db.prepare('SELECT * FROM gauges ORDER BY id').all();

  return gauges.map((gauge) => {
    const calibration = calibrationState(gauge.calibrated_until, today);
    const openLoan = getOpenLoanForGauge(db, gauge.id);
    const activeReservation = activeReservationRows(db, gauge.id, nowMs)[0] ?? null;
    return gaugeSummary(gauge, calibration, openLoan, activeReservation, nowMs);
  });
}

/**
 * Issue one gauge to an active operator.
 *
 * Actor role is checked by the route guard (window.operate). Every business
 * refusal appends a GAUGE_ISSUE_REJECTED audit event and changes no stock or
 * custody state; an accepted issue updates gauge, loan, optional reservation
 * and audit in one BEGIN IMMEDIATE transaction.
 *
 * Returns { ok: true, status: 201, body } or
 *         { ok: false, status, error, message, details? }.
 */
export function issueGauge(db, clock, { actor, operatorQuery, gaugeQuery, jobQuery = null }) {
  const nowMs = clock.nowMs();
  const today = clock.today();

  return withImmediateTransaction(db, () => {
    let resolvedGaugeId = null;

    const reject = (status, error, message, details = null) => {
      const entityId =
        resolvedGaugeId ?? (cleanInput(gaugeQuery) === '' ? 'unknown' : cleanInput(gaugeQuery));
      appendAuditEvent(db, {
        occurredAtMs: nowMs,
        actorUserId: actor.id,
        actorLabel: actor.username,
        action: 'GAUGE_ISSUE_REJECTED',
        entityType: 'gauge',
        entityId,
        payload: {
          error,
          message,
          operatorQuery: cleanInput(operatorQuery),
          gaugeQuery: cleanInput(gaugeQuery),
          jobQuery: jobQuery === null || jobQuery === undefined ? null : cleanInput(jobQuery),
          ...(details ? { details } : {}),
        },
      });
      return { ok: false, status, error, message, ...(details ? { details } : {}) };
    };

    // 1. Operator must exist and be active; inactive Karthik is blocked here.
    const operatorResult = resolveOperator(db, operatorQuery);
    if (!operatorResult.ok) {
      if (operatorResult.error === 'ambiguous') {
        return reject(
          409,
          'operator_ambiguous',
          'More than one operator matches that name; use the badge or full name.',
          { candidates: operatorResult.candidates },
        );
      }
      return reject(404, 'operator_not_found', 'No operator matches that badge or name.');
    }
    const operator = operatorResult.operator;
    if (operator.active !== 1) {
      return reject(
        409,
        'operator_inactive',
        `Operator ${operator.name} (${operator.badge_id}) is inactive since ${operator.exit_date ?? 'an earlier date'} and cannot be issued a gauge.`,
        { operator: operatorSummary(operator) },
      );
    }

    // 2. Gauge code/serial must resolve unambiguously.
    const gaugeResult = resolveGauge(db, gaugeQuery);
    if (!gaugeResult.ok) {
      if (gaugeResult.error === 'ambiguous') {
        return reject(409, 'gauge_ambiguous', 'More than one gauge matches that code; use the G-xxx code.', {
          candidates: gaugeResult.candidates,
        });
      }
      if (gaugeResult.error === 'invalid') {
        return reject(400, 'invalid_code', 'A gauge code or serial is required.');
      }
      return reject(404, 'gauge_not_found', 'No gauge matches that code or serial.');
    }
    const gauge = gaugeResult.gauge;
    resolvedGaugeId = gauge.id;

    // 3. Hard quality gate: expired gauges are never issued, even while out.
    const calibration = calibrationState(gauge.calibrated_until, today);
    if (calibration.expired) {
      return reject(
        409,
        'gauge_expired',
        `Gauge ${gauge.id} is expired (calibrated until ${gauge.calibrated_until}) and cannot be issued.`,
        {
          gaugeId: gauge.id,
          calibratedUntil: gauge.calibrated_until,
          calibration,
        },
      );
    }

    // 4. Physical status and existing custody: prevents double issuing.
    const openLoan = getOpenLoanForGauge(db, gauge.id);
    if (gauge.status !== 'IN_TOOL_ROOM' || openLoan) {
      let message;
      const details = {
        gaugeId: gauge.id,
        status: gauge.status,
        calibratedUntil: gauge.calibrated_until,
      };
      if (openLoan) {
        details.openLoan = loanSummary(openLoan, calibration);
        message = `Gauge ${gauge.id} is already issued to ${openLoan.operator_name} (${openLoan.operator_badge}).`;
      } else if (gauge.status === 'OUT_FOR_CALIBRATION') {
        message = `Gauge ${gauge.id} is out for calibration and cannot be issued.`;
      } else if (gauge.status === 'QUARANTINED') {
        message = `Gauge ${gauge.id} is quarantined and cannot be issued.`;
      } else {
        message = `Gauge ${gauge.id} is not available for issue (status ${gauge.status}).`;
      }
      return reject(409, 'gauge_unavailable', message, details);
    }

    // 5. Optional job must exist if supplied.
    let requestedJob = null;
    if (jobQuery !== null && jobQuery !== undefined && String(jobQuery).trim() !== '') {
      const jobResult = resolveJob(db, jobQuery);
      if (!jobResult.ok) {
        if (jobResult.error === 'ambiguous') {
          return reject(409, 'job_ambiguous', 'More than one job matches that code; use the J-xxxx code.', {
            candidates: jobResult.candidates,
          });
        }
        return reject(404, 'job_not_found', `No job matches "${cleanInput(jobQuery)}".`);
      }
      requestedJob = jobResult.job;
    }

    // 6. Lazy reservation expiry, then reservation-aware issuing.
    expireStaleReservations(db, nowMs, gauge.id);
    const activeReservation = activeReservationRows(db, gauge.id, nowMs)[0] ?? null;
    let claimReservation = null;
    let jobId = requestedJob ? requestedJob.id : null;

    if (activeReservation) {
      const reservation = reservationSummary(activeReservation, nowMs);
      if (operator.badge_id !== activeReservation.for_operator) {
        return reject(
          409,
          'gauge_reserved',
          `Gauge ${gauge.id} is reserved for ${activeReservation.operator_name} (${activeReservation.for_operator}) from ${iso(activeReservation.starts_at_ms)} to ${iso(activeReservation.ends_at_ms)} (job ${activeReservation.job_id}).`,
          { reservation },
        );
      }
      if (nowMs < activeReservation.starts_at_ms) {
        return reject(
          409,
          'reservation_not_started',
          `Gauge ${gauge.id} is reserved for ${activeReservation.operator_name} (${activeReservation.for_operator}) from ${iso(activeReservation.starts_at_ms)} to ${iso(activeReservation.ends_at_ms)} and cannot be issued before the window starts.`,
          { reservation },
        );
      }
      if (nowMs >= activeReservation.ends_at_ms) {
        // Defensive only: expireStaleReservations should already have removed it.
        return reject(409, 'gauge_reserved', `Gauge ${gauge.id} has a reservation that is no longer active.`, {
          reservation,
        });
      }
      if (requestedJob && requestedJob.id !== activeReservation.job_id) {
        return reject(
          409,
          'reservation_job_mismatch',
          `Gauge ${gauge.id} is reserved for job ${activeReservation.job_id}; leave the job blank or use that job.`,
          { reservation },
        );
      }
      claimReservation = activeReservation;
      jobId = activeReservation.job_id;
    }

    // 7. Mutations + audit. The guarded gauge update is the last line of
    // defence against double-issuing, on top of BEGIN IMMEDIATE and the
    // partial unique open-loan index.
    const gaugeUpdate = db
      .prepare("UPDATE gauges SET status = 'ISSUED' WHERE id = ? AND status = 'IN_TOOL_ROOM'")
      .run(gauge.id);
    if (gaugeUpdate.changes !== 1) {
      throw new Error(`Gauge ${gauge.id} changed state during issue transaction`);
    }

    const loanInsert = db
      .prepare(
        `INSERT INTO loans
           (kind, item_id, operator_badge, job_id, qty_issued, qty_open, status,
            issued_at_ms, origin, issued_by, fulfilled_reservation_id, closed_at_ms)
         VALUES ('GAUGE', ?, ?, ?, 1, 1, 'OPEN', ?, 'LIVE', ?, ?, NULL)`,
      )
      .run(gauge.id, operator.badge_id, jobId, nowMs, actor.id, claimReservation ? claimReservation.id : null);
    const loanId = Number(loanInsert.lastInsertRowid);

    if (claimReservation) {
      const reservationUpdate = db
        .prepare(
          `UPDATE reservations
           SET status = 'FULFILLED', closed_by = ?, closed_at_ms = ?, close_reason = NULL
           WHERE id = ? AND status = 'ACTIVE'`,
        )
        .run(actor.id, nowMs, claimReservation.id);
      if (reservationUpdate.changes !== 1) {
        throw new Error(`Reservation ${claimReservation.id} changed state during claim`);
      }
    }

    appendAuditEvent(db, {
      occurredAtMs: nowMs,
      actorUserId: actor.id,
      actorLabel: actor.username,
      action: 'GAUGE_ISSUED',
      entityType: 'loan',
      entityId: String(loanId),
      payload: {
        loanId,
        gaugeId: gauge.id,
        serial: gauge.serial,
        operator: { badgeId: operator.badge_id, name: operator.name },
        jobId,
        issuedAtMs: nowMs,
        calibratedUntil: gauge.calibrated_until,
        calibrationState: calibration.state,
        reservationId: claimReservation ? claimReservation.id : null,
        origin: 'LIVE',
      },
    });

    if (claimReservation) {
      appendAuditEvent(db, {
        occurredAtMs: nowMs,
        actorUserId: actor.id,
        actorLabel: actor.username,
        action: 'RESERVATION_FULFILLED',
        entityType: 'reservation',
        entityId: String(claimReservation.id),
        payload: {
          reservationId: claimReservation.id,
          gaugeId: gauge.id,
          forOperator: claimReservation.for_operator,
          jobId: claimReservation.job_id,
          loanId,
        },
      });
    }

    const warnings = [];
    if (calibration.dueToday) {
      warnings.push({
        code: 'DUE_TODAY',
        message: `Gauge ${gauge.id} is due for calibration today (${gauge.calibrated_until}); issued with a warning.`,
      });
    } else if (calibration.dueSoon) {
      warnings.push({
        code: 'DUE_SOON',
        message: `Gauge ${gauge.id} is due for calibration in ${calibration.daysUntil} day${calibration.daysUntil === 1 ? '' : 's'} (${gauge.calibrated_until}).`,
      });
    }

    const claimedRow = claimReservation ? getReservationById(db, claimReservation.id) : null;

    return {
      ok: true,
      status: 201,
      body: {
        loan: {
          id: loanId,
          gaugeId: gauge.id,
          status: 'OPEN',
          operator: operatorSummary(operator),
          jobId,
          issuedAt: iso(nowMs),
          issuedAtMs: nowMs,
          fulfilledReservationId: claimReservation ? claimReservation.id : null,
          origin: 'LIVE',
        },
        gauge: {
          id: gauge.id,
          description: gauge.description,
          serial: gauge.serial,
          status: 'ISSUED',
          calibratedUntil: gauge.calibrated_until,
          calibration,
        },
        job: jobId ? getJobById(db, jobId) : null,
        reservation: claimedRow ? reservationSummary(claimedRow, nowMs) : null,
        warnings,
      },
    };
  });
}

/**
 * Return a gauge against its open loan.
 *
 * INTACT -> IN_TOOL_ROOM (an active reservation stays active and keeps holding
 * the gauge for its named operator). DAMAGED -> QUARANTINED and any active
 * reservation is CANCELLED. Returns are accepted even when the gauge is
 * expired or the borrower is inactive. Every refusal appends
 * GAUGE_RETURN_REJECTED; every accepted return appends GAUGE_RETURNED and a
 * gauge_returns row in the same transaction.
 */
export function returnGauge(db, clock, { actor, gaugeQuery, condition, notes = null }) {
  const nowMs = clock.nowMs();
  const today = clock.today();

  if (!RETURN_CONDITIONS.includes(condition)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_condition',
      message: 'Condition must be INTACT or DAMAGED.',
    };
  }

  return withImmediateTransaction(db, () => {
    let resolvedGaugeId = null;

    const reject = (status, error, message, details = null) => {
      const entityId =
        resolvedGaugeId ?? (cleanInput(gaugeQuery) === '' ? 'unknown' : cleanInput(gaugeQuery));
      appendAuditEvent(db, {
        occurredAtMs: nowMs,
        actorUserId: actor.id,
        actorLabel: actor.username,
        action: 'GAUGE_RETURN_REJECTED',
        entityType: 'gauge',
        entityId,
        payload: {
          error,
          message,
          gaugeQuery: cleanInput(gaugeQuery),
          condition,
          ...(details ? { details } : {}),
        },
      });
      return { ok: false, status, error, message, ...(details ? { details } : {}) };
    };

    const gaugeResult = resolveGauge(db, gaugeQuery);
    if (!gaugeResult.ok) {
      if (gaugeResult.error === 'ambiguous') {
        return reject(409, 'gauge_ambiguous', 'More than one gauge matches that code; use the G-xxx code.', {
          candidates: gaugeResult.candidates,
        });
      }
      if (gaugeResult.error === 'invalid') {
        return reject(400, 'invalid_code', 'A gauge code or serial is required.');
      }
      return reject(404, 'gauge_not_found', 'No gauge matches that code or serial.');
    }

    const gauge = gaugeResult.gauge;
    resolvedGaugeId = gauge.id;
    expireStaleReservations(db, nowMs, gauge.id);

    const openLoan = getOpenLoanForGauge(db, gauge.id);
    if (!openLoan) {
      return reject(
        409,
        'no_open_loan',
        `Gauge ${gauge.id} is not currently issued and cannot be returned.`,
        { gaugeId: gauge.id, status: gauge.status },
      );
    }

    const calibration = calibrationState(gauge.calibrated_until, today);
    const statusAfter = condition === 'DAMAGED' ? 'QUARANTINED' : 'IN_TOOL_ROOM';
    const cleaned = cleanNotes(notes);
    const activeReservations = activeReservationRows(db, gauge.id, nowMs);
    const heldReservation = condition === 'INTACT' ? activeReservations[0] ?? null : null;
    const cancelledReservationRows = condition === 'DAMAGED' ? activeReservations : [];

    // The schema trigger for gauge_returns requires the loan to still be OPEN,
    // so record the return row first, then close the loan and move the gauge.
    const returnEvent = appendAuditEvent(db, {
      occurredAtMs: nowMs,
      actorUserId: actor.id,
      actorLabel: actor.username,
      action: 'GAUGE_RETURNED',
      entityType: 'loan',
      entityId: String(openLoan.id),
      payload: {
        loanId: openLoan.id,
        gaugeId: gauge.id,
        serial: gauge.serial,
        condition,
        notes: cleaned,
        returnedAtMs: nowMs,
        operator: {
          badgeId: openLoan.operator_badge,
          name: openLoan.operator_name,
          active: openLoan.operator_active === 1,
          exitDate: openLoan.operator_exit_date ?? null,
        },
        jobId: openLoan.job_id ?? null,
        issuedAtMs: openLoan.issued_at_ms,
        wasExpiredWhileOut: calibration.expired,
        calibrationState: calibration.state,
        calibratedUntil: gauge.calibrated_until,
        gaugeStatusAfter: statusAfter,
        reservationIdsHeld: heldReservation ? [heldReservation.id] : [],
        reservationIdsCancelled: cancelledReservationRows.map((row) => row.id),
      },
    });

    db.prepare(
      `INSERT INTO gauge_returns
         (loan_id, condition, returned_at_ms, returned_by, notes, event_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(openLoan.id, condition, nowMs, actor.id, cleaned, returnEvent.id);

    const loanUpdate = db
      .prepare(
        `UPDATE loans
         SET status = 'CLOSED', qty_open = 0, closed_at_ms = ?
         WHERE id = ? AND status = 'OPEN'`,
      )
      .run(nowMs, openLoan.id);
    if (loanUpdate.changes !== 1) {
      throw new Error(`Loan ${openLoan.id} changed state during return transaction`);
    }

    const gaugeUpdate = db
      .prepare("UPDATE gauges SET status = ? WHERE id = ? AND status = 'ISSUED'")
      .run(statusAfter, gauge.id);
    if (gaugeUpdate.changes !== 1) {
      throw new Error(`Gauge ${gauge.id} was not in ISSUED state during return transaction`);
    }

    const cancelledReservations = [];
    for (const row of cancelledReservationRows) {
      const update = db
        .prepare(
          `UPDATE reservations
           SET status = 'CANCELLED', closed_by = ?, closed_at_ms = ?, close_reason = 'gauge_quarantined_on_return'
           WHERE id = ? AND status = 'ACTIVE'`,
        )
        .run(actor.id, nowMs, row.id);
      if (update.changes === 1) {
        appendAuditEvent(db, {
          occurredAtMs: nowMs,
          actorUserId: actor.id,
          actorLabel: actor.username,
          action: 'RESERVATION_CANCELLED',
          entityType: 'reservation',
          entityId: String(row.id),
          payload: {
            reservationId: row.id,
            gaugeId: gauge.id,
            forOperator: row.for_operator,
            jobId: row.job_id,
            loanId: openLoan.id,
            reason: 'gauge_quarantined_on_return',
          },
        });
        const finalRow = getReservationById(db, row.id);
        cancelledReservations.push(reservationSummary(finalRow, nowMs));
      }
    }

    const warnings = [];
    if (calibration.expired) {
      warnings.push({
        code: 'CALIBRATION_EXPIRED',
        message: `Gauge ${gauge.id} calibration expired on ${gauge.calibrated_until}; it must be recalibrated before reissue.`,
      });
    } else if (calibration.dueToday) {
      warnings.push({
        code: 'DUE_TODAY',
        message: `Gauge ${gauge.id} is due for calibration today (${gauge.calibrated_until}).`,
      });
    } else if (calibration.dueSoon) {
      warnings.push({
        code: 'DUE_SOON',
        message: `Gauge ${gauge.id} is due for calibration in ${calibration.daysUntil} day${calibration.daysUntil === 1 ? '' : 's'} (${gauge.calibrated_until}).`,
      });
    }
    if (condition === 'DAMAGED') {
      warnings.push({
        code: 'QUARANTINED',
        message: `Gauge ${gauge.id} was returned damaged and is quarantined.`,
      });
    }
    if (heldReservation) {
      warnings.push({
        code: 'RESERVED_HOLD',
        message: `Gauge ${gauge.id} is held for ${heldReservation.operator_name} (${heldReservation.for_operator}) from ${iso(heldReservation.starts_at_ms)} to ${iso(heldReservation.ends_at_ms)} (job ${heldReservation.job_id}) and cannot be issued to others.`,
      });
    }

    const heldSummary = heldReservation ? reservationSummary(heldReservation, nowMs) : null;

    return {
      ok: true,
      status: 200,
      body: {
        loan: {
          id: openLoan.id,
          gaugeId: gauge.id,
          status: 'CLOSED',
          operator: {
            badgeId: openLoan.operator_badge,
            name: openLoan.operator_name,
            active: openLoan.operator_active === 1,
            exitDate: openLoan.operator_exit_date ?? null,
          },
          jobId: openLoan.job_id ?? null,
          issuedAt: iso(openLoan.issued_at_ms),
          returnedAt: iso(nowMs),
          returnedAtMs: nowMs,
          condition,
          notes: cleaned,
        },
        gauge: {
          id: gauge.id,
          description: gauge.description,
          serial: gauge.serial,
          status: statusAfter,
          calibratedUntil: gauge.calibrated_until,
          calibration,
        },
        reservationHold: heldSummary,
        cancelledReservations,
        warnings,
      },
    };
  });
}
