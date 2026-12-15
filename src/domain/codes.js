/**
 * Code normalisation from ASSUMPTIONS A-05:
 * trim, uppercase, keep only A-Z/0-9; leading zeros are retained.
 * Matching is exact against normalised aliases; no fuzzy/prefix guessing.
 */
export function normalizeCode(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function normalizeName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function operatorSummary(row) {
  return {
    badgeId: row.badge_id,
    name: row.name,
    active: row.active === 1,
    exitDate: row.exit_date ?? null,
  };
}

export function jobSummary(row) {
  return {
    id: row.id,
    machine: row.machine,
    partNo: row.part_no,
  };
}

function selectOperators(db) {
  return db.prepare('SELECT badge_id, name, active, exit_date FROM operators ORDER BY badge_id').all();
}

/**
 * Resolve an operator from a badge (B-0101 / b0101 / "B 0101") or full name
 * (case-insensitive, collapsed whitespace). Returns { ok, operator } or
 * { ok: false, error: 'not_found' | 'ambiguous', candidates? }.
 */
export function resolveOperator(db, rawQuery) {
  const badgeKey = normalizeCode(rawQuery);
  const nameKey = normalizeName(rawQuery);
  if (badgeKey === '' && nameKey === '') {
    return { ok: false, error: 'not_found', candidates: [] };
  }

  const operators = selectOperators(db);
  const matches = operators.filter((operator) => {
    const badgeMatch = badgeKey !== '' && normalizeCode(operator.badge_id) === badgeKey;
    const nameMatch = nameKey !== '' && normalizeName(operator.name) === nameKey;
    return badgeMatch || nameMatch;
  });

  const distinctBadges = new Set(matches.map((operator) => operator.badge_id));
  if (distinctBadges.size === 1) {
    return { ok: true, operator: matches[0] };
  }
  if (distinctBadges.size > 1) {
    return {
      ok: false,
      error: 'ambiguous',
      candidates: matches.map(operatorSummary),
    };
  }
  return { ok: false, error: 'not_found', candidates: [] };
}

/**
 * Lookup used by the window UI: an exact badge/name match wins; otherwise a
 * case-insensitive substring match returns selectable candidates. This never
 * auto-issues anything; the issue endpoint only accepts exact badge/name.
 */
export function lookupOperators(db, rawQuery = '') {
  const query = String(rawQuery ?? '').trim().slice(0, 64);
  if (query === '') {
    return { operators: selectOperators(db).map(operatorSummary) };
  }

  const exact = resolveOperator(db, query);
  if (exact.ok) {
    return { operators: [operatorSummary(exact.operator)] };
  }
  if (exact.error === 'ambiguous') {
    return { operators: exact.candidates };
  }

  const badgeKey = normalizeCode(query);
  const nameKey = normalizeName(query);
  const matches = selectOperators(db).filter((operator) => {
    const badge = normalizeCode(operator.badge_id);
    const name = normalizeName(operator.name);
    return (badgeKey !== '' && badge.includes(badgeKey)) || (nameKey !== '' && name.includes(nameKey));
  });
  return { operators: matches.slice(0, 20).map(operatorSummary) };
}

/**
 * Resolve a gauge from its ID or serial (G-001, g001, VC2231, "mm 0412").
 * Returns { ok: true, gauge } or { ok: false, error, candidates? }.
 */
export function resolveGauge(db, rawQuery) {
  const code = normalizeCode(rawQuery);
  if (code === '') return { ok: false, error: 'invalid', candidates: [] };

  const gauges = db.prepare('SELECT * FROM gauges ORDER BY id').all();
  const matches = gauges.filter(
    (gauge) => normalizeCode(gauge.id) === code || normalizeCode(gauge.serial) === code,
  );
  if (matches.length === 1) return { ok: true, gauge: matches[0] };
  if (matches.length > 1) {
    return {
      ok: false,
      error: 'ambiguous',
      candidates: matches.map((gauge) => ({ id: gauge.id, serial: gauge.serial })),
    };
  }
  return { ok: false, error: 'not_found', candidates: [] };
}

export function resolveJob(db, rawQuery) {
  const code = normalizeCode(rawQuery);
  if (code === '') return { ok: false, error: 'invalid' };

  const jobs = db.prepare('SELECT id, machine, part_no FROM jobs ORDER BY id').all();
  const matches = jobs.filter((job) => normalizeCode(job.id) === code);
  if (matches.length === 1) return { ok: true, job: matches[0] };
  if (matches.length > 1) {
    return { ok: false, error: 'ambiguous', candidates: matches.map(jobSummary) };
  }
  return { ok: false, error: 'not_found' };
}
