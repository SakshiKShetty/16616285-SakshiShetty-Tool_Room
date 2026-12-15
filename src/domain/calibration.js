/**
 * Calibration date semantics from ASSUMPTIONS A-02 / BR-02:
 * calibrated_until is inclusive through the end of that IST calendar date.
 * A gauge is expired from 00:00 IST the following day; due-today is valid and
 * flagged; "due within 7 days" covers 0..7 days ahead.
 */
export function calibrationState(calibratedUntil, today) {
  const calibratedMs = Date.parse(`${calibratedUntil}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);

  if (!Number.isFinite(calibratedMs) || !Number.isFinite(todayMs)) {
    return {
      state: 'UNKNOWN',
      label: 'Calibration date invalid',
      daysUntil: null,
      expired: false,
      dueToday: false,
      dueSoon: false,
    };
  }

  const daysUntil = Math.round((calibratedMs - todayMs) / 86_400_000);

  if (daysUntil < 0) {
    const overdueDays = Math.abs(daysUntil);
    return {
      state: 'EXPIRED',
      label: overdueDays === 1 ? 'Expired yesterday' : `Expired ${overdueDays} days ago`,
      daysUntil,
      expired: true,
      dueToday: false,
      dueSoon: false,
    };
  }
  if (daysUntil === 0) {
    return {
      state: 'DUE_TODAY',
      label: 'Due today',
      daysUntil,
      expired: false,
      dueToday: true,
      dueSoon: false,
    };
  }
  if (daysUntil <= 7) {
    return {
      state: 'DUE_SOON',
      label: daysUntil === 1 ? 'Due in 1 day' : `Due in ${daysUntil} days`,
      daysUntil,
      expired: false,
      dueToday: false,
      dueSoon: true,
    };
  }
  return {
    state: 'OK',
    label: 'Calibration OK',
    daysUntil,
    expired: false,
    dueToday: false,
    dueSoon: false,
  };
}
