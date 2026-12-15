const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30, no daylight saving

export const DEMO_CLOCK_ISO = '2026-11-10T09:00:00+05:30';

function requireValidIsoWithOffset(value) {
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new Error(
      'TOOLROOM_NOW must be "live" or an ISO-8601 timestamp with an explicit offset (for example 2026-11-10T09:00:00+05:30)',
    );
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new Error(`TOOLROOM_NOW is not a valid timestamp: ${value}`);
  }
  return ms;
}

/**
 * Returns a Date whose UTC fields are the IST wall-clock fields of `instant`.
 */
function shiftToIst(instant) {
  return new Date(instant.getTime() + IST_OFFSET_MS);
}

/**
 * Format an instant as an ISO-8601 string with the IST offset (+05:30).
 */
export function toIstIso(instant) {
  return shiftToIst(instant).toISOString().replace(/Z$/, '+05:30');
}

/**
 * IST calendar date (YYYY-MM-DD) for an instant. This is the date used for
 * calibration expiry, due flags and reservation calendar checks.
 */
export function istDateString(instant) {
  return shiftToIst(instant).toISOString().slice(0, 10);
}

/**
 * Create the single injected business clock. No browser or OS-local time is
 * used for policy decisions; `live` simply means "real time now".
 *
 * @param {string} [setting] "live" or an ISO-8601 timestamp with offset.
 */
export function createClock(setting = DEMO_CLOCK_ISO) {
  const raw = String(setting ?? '').trim() || DEMO_CLOCK_ISO;

  if (raw.toLowerCase() === 'live') {
    const now = () => new Date();
    return Object.freeze({
      mode: 'live',
      setting: 'live',
      now,
      nowMs: () => now().getTime(),
      nowIso: () => toIstIso(now()),
      today: () => istDateString(now()),
    });
  }

  const fixedMs = requireValidIsoWithOffset(raw);
  const now = () => new Date(fixedMs);
  return Object.freeze({
    mode: 'fixed',
    setting: raw,
    now,
    nowMs: () => fixedMs,
    nowIso: () => toIstIso(new Date(fixedMs)),
    today: () => istDateString(new Date(fixedMs)),
  });
}
