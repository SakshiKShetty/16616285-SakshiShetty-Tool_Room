import { createHash, randomBytes } from 'node:crypto';

import { appendAuditEvent } from '../db/audit.js';
import { withImmediateTransaction } from '../db/connection.js';
import { hashPin, verifyPin } from './pin.js';
import { permissionsForRole } from './rbac.js';
import { SESSION_TTL_MS } from './cookies.js';

export { SESSION_TTL_MS };

const MAX_USERNAME_LENGTH = 64;

// Used only to equalise timing when a username does not exist, so an attacker
// cannot cheaply distinguish "unknown user" from "wrong PIN" by latency.
const DUMMY_PIN_HASH = hashPin('0000');

export function hashSessionToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function publicUser(row) {
  return Object.freeze({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    permissions: Object.freeze(permissionsForRole(row.role)),
  });
}

function safeAuditUsername(username) {
  const cleaned = String(username ?? '').trim().slice(0, MAX_USERNAME_LENGTH);
  return cleaned === '' ? '(empty)' : cleaned;
}

/**
 * Verify username + PIN against the stored scrypt hash, then create one
 * session row. Returns null for any invalid credential; the raw session token
 * is returned once to be placed in an HttpOnly cookie and is never stored.
 */
export function loginStaff(db, clock, { username, pin }) {
  const nowMs = clock.nowMs();
  const attemptedUsername = String(username ?? '').trim();
  const user = db
    .prepare(
      `SELECT id, username, display_name, role, pin_hash, active
       FROM users
       WHERE username = ?`,
    )
    .get(attemptedUsername);

  const pinMatches = verifyPin(pin, user ? user.pin_hash : DUMMY_PIN_HASH);
  const credentialsValid = Boolean(user) && user.active === 1 && pinMatches;

  if (!credentialsValid) {
    withImmediateTransaction(db, () => {
      db.prepare('DELETE FROM sessions WHERE expires_at_ms <= ?').run(nowMs);
      appendAuditEvent(db, {
        occurredAtMs: nowMs,
        actorUserId: null,
        actorLabel: 'anonymous',
        action: 'STAFF_LOGIN_FAILED',
        entityType: 'user',
        entityId: user ? String(user.id) : 'unknown',
        payload: {
          attemptedUsername: safeAuditUsername(attemptedUsername),
          reason: 'invalid_credentials',
        },
      });
    });
    return null;
  }

  return withImmediateTransaction(db, () => {
    // Opportunistic cleanup keeps the sessions table small without a timer.
    db.prepare('DELETE FROM sessions WHERE expires_at_ms <= ?').run(nowMs);

    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(token);
    const expiresAtMs = nowMs + SESSION_TTL_MS;

    db.prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at_ms, last_seen_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(tokenHash, user.id, nowMs, nowMs, expiresAtMs);

    appendAuditEvent(db, {
      occurredAtMs: nowMs,
      actorUserId: user.id,
      actorLabel: user.username,
      action: 'STAFF_LOGIN',
      entityType: 'user',
      entityId: String(user.id),
      payload: {
        username: user.username,
        role: user.role,
        sessionExpiresAtMs: expiresAtMs,
      },
    });

    return {
      token,
      expiresAtMs,
      user: publicUser(user),
    };
  });
}

/**
 * Resolve a raw cookie token to an active staff session. Expired sessions and
 * sessions belonging to inactive users are removed. A valid session gets a
 * sliding idle expiry; the session row stores only the token hash.
 */
export function authenticateSession(db, clock, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 256) return null;

  const nowMs = clock.nowMs();
  const tokenHash = hashSessionToken(token);
  const row = db
    .prepare(
      `SELECT s.token_hash, s.created_at_ms, s.last_seen_ms, s.expires_at_ms,
              u.id AS id, u.username, u.display_name, u.role, u.active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash);

  if (!row) return null;

  if (row.expires_at_ms <= nowMs || row.active !== 1) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  const expiresAtMs = nowMs + SESSION_TTL_MS;
  db.prepare('UPDATE sessions SET last_seen_ms = ?, expires_at_ms = ? WHERE token_hash = ?').run(
    nowMs,
    expiresAtMs,
    tokenHash,
  );

  return {
    token,
    session: {
      tokenHash,
      createdAtMs: row.created_at_ms,
      lastSeenMs: nowMs,
      expiresAtMs,
    },
    user: publicUser(row),
  };
}

/**
 * Delete a session by raw token and append a logout event when the session
 * existed. Idempotent: logging out with no/invalid/old cookie is not an error.
 */
export function logoutStaff(db, clock, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 256) {
    return { loggedOut: false };
  }

  const nowMs = clock.nowMs();
  const tokenHash = hashSessionToken(token);

  return withImmediateTransaction(db, () => {
    const row = db
      .prepare(
        `SELECT s.token_hash, s.user_id, u.username, u.role
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash);

    if (!row) return { loggedOut: false };

    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    appendAuditEvent(db, {
      occurredAtMs: nowMs,
      actorUserId: row.user_id,
      actorLabel: row.username,
      action: 'STAFF_LOGOUT',
      entityType: 'user',
      entityId: String(row.user_id),
      payload: {
        username: row.username,
        role: row.role,
      },
    });

    return { loggedOut: true };
  });
}
