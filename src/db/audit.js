import { createHash } from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);

/**
 * Deterministic JSON with sorted object keys. Stored in payload_json so the
 * same payload always produces the same hash, independent of property order.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? 'null' : canonicalJson(entry))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/**
 * Hash one audit row's immutable material. The stored payload_json is hashed
 * verbatim, so verification never depends on JSON re-serialisation.
 */
export function computeEventHash({
  prevHash,
  occurredAtMs,
  actorUserId,
  actorLabel,
  action,
  entityType,
  entityId,
  payloadJson,
  reversesEventId,
}) {
  const material = JSON.stringify([
    prevHash,
    occurredAtMs,
    actorUserId ?? null,
    actorLabel,
    action,
    entityType,
    entityId,
    payloadJson,
    reversesEventId ?? null,
  ]);
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

function requireNonEmptyText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Audit event field "${field}" must be a non-empty string`);
  }
}

/**
 * Append one audit event to the hash chain. Callers must invoke this inside
 * their BEGIN IMMEDIATE transaction so the state change and audit row commit
 * together. Existing rows are never updated or deleted.
 */
export function appendAuditEvent(
  db,
  {
    occurredAtMs,
    actorUserId = null,
    actorLabel,
    action,
    entityType,
    entityId,
    payload = {},
    reversesEventId = null,
  },
) {
  if (!Number.isInteger(occurredAtMs)) {
    throw new Error('Audit event "occurredAtMs" must be an integer epoch-millisecond timestamp');
  }
  if (actorUserId !== null && !Number.isInteger(actorUserId)) {
    throw new Error('Audit event "actorUserId" must be an integer or null');
  }
  if (reversesEventId !== null && !Number.isInteger(reversesEventId)) {
    throw new Error('Audit event "reversesEventId" must be an integer or null');
  }
  requireNonEmptyText(actorLabel, 'actorLabel');
  requireNonEmptyText(action, 'action');
  requireNonEmptyText(entityType, 'entityType');
  requireNonEmptyText(entityId, 'entityId');

  const payloadJson = canonicalJson(payload);
  const previous = db.prepare('SELECT event_hash FROM audit_events ORDER BY id DESC LIMIT 1').get();
  const prevHash = previous ? previous.event_hash : GENESIS_HASH;
  const eventHash = computeEventHash({
    prevHash,
    occurredAtMs,
    actorUserId,
    actorLabel,
    action,
    entityType,
    entityId,
    payloadJson,
    reversesEventId,
  });

  const result = db
    .prepare(
      `INSERT INTO audit_events
         (occurred_at_ms, actor_user_id, actor_label, action, entity_type, entity_id,
          payload_json, reverses_event_id, prev_hash, event_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      occurredAtMs,
      actorUserId,
      actorLabel,
      action,
      entityType,
      entityId,
      payloadJson,
      reversesEventId,
      prevHash,
      eventHash,
    );

  return {
    id: Number(result.lastInsertRowid),
    occurredAtMs,
    prevHash,
    eventHash,
    payloadJson,
  };
}

/**
 * Recompute the entire chain in id order. Returns a summary rather than
 * throwing so startup/tests can report exactly where a break is.
 */
export function verifyAuditChain(db) {
  const rows = db.prepare('SELECT * FROM audit_events ORDER BY id ASC').all();
  let expectedPrevHash = GENESIS_HASH;
  let checked = 0;

  for (const row of rows) {
    checked += 1;
    const computed = computeEventHash({
      prevHash: expectedPrevHash,
      occurredAtMs: row.occurred_at_ms,
      actorUserId: row.actor_user_id,
      actorLabel: row.actor_label,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      payloadJson: row.payload_json,
      reversesEventId: row.reverses_event_id,
    });

    if (row.prev_hash !== expectedPrevHash || row.event_hash !== computed) {
      return {
        ok: false,
        count: rows.length,
        checked,
        brokenAtId: row.id,
        reason: row.prev_hash !== expectedPrevHash ? 'prev_hash mismatch' : 'event_hash mismatch',
      };
    }
    expectedPrevHash = row.event_hash;
  }

  return { ok: true, count: rows.length, checked };
}
