import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const PREFIX = 'scrypt';

/**
 * Hash a staff PIN with a random per-user salt. Stored format:
 *   scrypt$<salt base64url>$<derived key base64url>
 */
export function hashPin(pin) {
  const text = String(pin ?? '');
  if (text.length === 0) throw new Error('PIN must not be empty');
  const salt = randomBytes(SALT_LENGTH);
  const derived = scryptSync(text, salt, KEY_LENGTH);
  return `${PREFIX}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

/**
 * Constant-time verification. Returns false for malformed stored values.
 */
export function verifyPin(pin, storedHash) {
  try {
    if (typeof storedHash !== 'string') return false;
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== PREFIX) return false;
    const salt = Buffer.from(parts[1], 'base64url');
    const expected = Buffer.from(parts[2], 'base64url');
    if (salt.length !== SALT_LENGTH || expected.length !== KEY_LENGTH) return false;
    const actual = scryptSync(String(pin ?? ''), salt, KEY_LENGTH);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
