-- Tool Room Gauge & Cutting-Tool Manager — SQLite schema (v1)
-- Storage conventions:
--   * Instants are Unix epoch milliseconds (UTC), columns named *_at_ms.
--   * Calendar dates are ISO text YYYY-MM-DD in IST (UTC+05:30).
--   * Booleans are INTEGER 0/1. Tables are STRICT.
-- Applied once by src/db/migrate.js; schema version is PRAGMA user_version.

-- ---------------------------------------------------------------------------
-- Staff, sessions, operators, jobs
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  username      TEXT    NOT NULL COLLATE NOCASE UNIQUE,
  display_name  TEXT    NOT NULL CHECK (length(trim(display_name)) > 0),
  role          TEXT    NOT NULL CHECK (role IN ('keeper', 'supervisor', 'quality')),
  pin_hash      TEXT    NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
  token_hash    TEXT    PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at_ms INTEGER NOT NULL,
  last_seen_ms  INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  CHECK (expires_at_ms >= created_at_ms)
) STRICT;

CREATE INDEX ix_sessions_user ON sessions(user_id);
CREATE INDEX ix_sessions_expires ON sessions(expires_at_ms);

CREATE TABLE operators (
  badge_id  TEXT    PRIMARY KEY,
  name      TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  active    INTEGER NOT NULL CHECK (active IN (0, 1)),
  exit_date TEXT    CHECK (exit_date IS NULL OR exit_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CHECK (active = 1 OR exit_date IS NOT NULL)
) STRICT;

CREATE INDEX ix_operators_name ON operators(name COLLATE NOCASE);

CREATE TABLE jobs (
  id      TEXT PRIMARY KEY,
  machine TEXT NOT NULL CHECK (length(trim(machine)) > 0),
  part_no TEXT NOT NULL CHECK (length(trim(part_no)) > 0)
) STRICT;

-- ---------------------------------------------------------------------------
-- Inventory: serialized gauges and counted cutting tools
-- ---------------------------------------------------------------------------

CREATE TABLE gauges (
  id               TEXT    PRIMARY KEY,
  description      TEXT    NOT NULL CHECK (length(trim(description)) > 0),
  serial           TEXT    NOT NULL UNIQUE CHECK (length(trim(serial)) > 0),
  calibrated_until TEXT    NOT NULL CHECK (calibrated_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status           TEXT    NOT NULL DEFAULT 'IN_TOOL_ROOM'
                   CHECK (status IN ('IN_TOOL_ROOM', 'ISSUED', 'OUT_FOR_CALIBRATION', 'QUARANTINED'))
) STRICT;

CREATE TABLE tools (
  id          TEXT    PRIMARY KEY,
  description TEXT    NOT NULL CHECK (length(trim(description)) > 0),
  unit        TEXT    NOT NULL DEFAULT 'pcs' CHECK (length(trim(unit)) > 0),
  on_hand     INTEGER NOT NULL CHECK (on_hand >= 0),
  min_qty     INTEGER NOT NULL CHECK (min_qty >= 0)
) STRICT;

-- ---------------------------------------------------------------------------
-- Reservations (gauge-only hard holds)
-- ---------------------------------------------------------------------------

CREATE TABLE reservations (
  id            INTEGER PRIMARY KEY,
  gauge_id      TEXT    NOT NULL REFERENCES gauges(id) ON DELETE RESTRICT,
  for_operator  TEXT    NOT NULL REFERENCES operators(badge_id) ON DELETE RESTRICT,
  job_id        TEXT    NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  starts_at_ms  INTEGER NOT NULL,
  ends_at_ms    INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'ACTIVE'
                CHECK (status IN ('ACTIVE', 'FULFILLED', 'EXPIRED', 'CANCELLED')),
  origin        TEXT    NOT NULL DEFAULT 'LIVE' CHECK (origin IN ('LIVE', 'SEED')),
  created_by    INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  created_at_ms INTEGER NOT NULL,
  closed_by     INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  closed_at_ms  INTEGER,
  close_reason  TEXT,
  CHECK (ends_at_ms > starts_at_ms),
  CHECK (
    (origin = 'LIVE' AND created_by IS NOT NULL)
    OR (origin = 'SEED' AND created_by IS NULL)
  ),
  CHECK (
    (status = 'ACTIVE' AND closed_at_ms IS NULL)
    OR (status <> 'ACTIVE' AND closed_at_ms IS NOT NULL)
  )
) STRICT;

CREATE UNIQUE INDEX ux_reservations_one_active_per_gauge
  ON reservations(gauge_id) WHERE status = 'ACTIVE';
CREATE INDEX ix_reservations_window ON reservations(status, ends_at_ms);
CREATE INDEX ix_reservations_operator ON reservations(for_operator, status);

-- ---------------------------------------------------------------------------
-- Custody loans; tool/Gauge return rows are created after audit_events
-- ---------------------------------------------------------------------------

CREATE TABLE loans (
  id                      INTEGER PRIMARY KEY,
  kind                    TEXT    NOT NULL CHECK (kind IN ('GAUGE', 'TOOL')),
  item_id                 TEXT    NOT NULL,
  operator_badge          TEXT    NOT NULL REFERENCES operators(badge_id) ON DELETE RESTRICT,
  job_id                  TEXT    REFERENCES jobs(id) ON DELETE RESTRICT,
  qty_issued              INTEGER NOT NULL CHECK (qty_issued > 0),
  qty_open                INTEGER NOT NULL,
  status                  TEXT    NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'VOIDED')),
  issued_at_ms            INTEGER NOT NULL,
  origin                  TEXT    NOT NULL DEFAULT 'LIVE' CHECK (origin IN ('LIVE', 'SEED')),
  issued_by               INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  fulfilled_reservation_id INTEGER REFERENCES reservations(id) ON DELETE RESTRICT,
  closed_at_ms            INTEGER,
  CHECK (
    (origin = 'LIVE' AND issued_by IS NOT NULL)
    OR (origin = 'SEED' AND issued_by IS NULL)
  ),
  CHECK (qty_open >= 0 AND qty_open <= qty_issued),
  CHECK (kind = 'TOOL' OR (qty_issued = 1 AND qty_open IN (0, 1))),
  CHECK (status <> 'OPEN' OR qty_open > 0),
  CHECK (
    (status = 'OPEN' AND closed_at_ms IS NULL)
    OR (status <> 'OPEN' AND qty_open = 0 AND closed_at_ms IS NOT NULL)
  )
) STRICT;

-- A gauge can have at most one open loan; two tabs cannot double-issue it.
CREATE UNIQUE INDEX ux_loans_one_open_gauge
  ON loans(item_id) WHERE kind = 'GAUGE' AND status = 'OPEN';
CREATE UNIQUE INDEX ux_loans_fulfilled_reservation
  ON loans(fulfilled_reservation_id) WHERE fulfilled_reservation_id IS NOT NULL;
CREATE INDEX ix_loans_item_status ON loans(kind, item_id, status);
CREATE INDEX ix_loans_operator_status ON loans(operator_badge, status);
CREATE INDEX ix_loans_open ON loans(status) WHERE status = 'OPEN';

-- ---------------------------------------------------------------------------
-- Append-only, hash-chained audit trail
-- ---------------------------------------------------------------------------

CREATE TABLE audit_events (
  id                INTEGER PRIMARY KEY,
  occurred_at_ms    INTEGER NOT NULL,
  actor_user_id     INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  actor_label       TEXT    NOT NULL CHECK (length(trim(actor_label)) > 0),
  action            TEXT    NOT NULL CHECK (length(trim(action)) > 0),
  entity_type       TEXT    NOT NULL CHECK (length(trim(entity_type)) > 0),
  entity_id         TEXT    NOT NULL CHECK (length(trim(entity_id)) > 0),
  payload_json      TEXT    NOT NULL CHECK (json_valid(payload_json)),
  reverses_event_id INTEGER UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  prev_hash         TEXT    NOT NULL CHECK (length(prev_hash) = 64),
  event_hash        TEXT    NOT NULL UNIQUE CHECK (length(event_hash) = 64)
) STRICT;

CREATE INDEX ix_audit_entity ON audit_events(entity_type, entity_id, id);
CREATE INDEX ix_audit_occurred ON audit_events(occurred_at_ms);
CREATE INDEX ix_audit_actor ON audit_events(actor_user_id, id);

CREATE TRIGGER trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only');
END;

CREATE TRIGGER trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only');
END;

-- ---------------------------------------------------------------------------
-- Returns, calibration records, explanations
-- ---------------------------------------------------------------------------

CREATE TABLE gauge_returns (
  id                   INTEGER PRIMARY KEY,
  loan_id              INTEGER NOT NULL REFERENCES loans(id) ON DELETE RESTRICT,
  condition            TEXT    NOT NULL CHECK (condition IN ('INTACT', 'DAMAGED')),
  returned_at_ms       INTEGER NOT NULL,
  returned_by          INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  notes                TEXT,
  event_id             INTEGER NOT NULL UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  reversed_by_event_id INTEGER UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  CHECK (reversed_by_event_id IS NULL OR reversed_by_event_id <> event_id)
) STRICT;

CREATE UNIQUE INDEX ux_gauge_returns_one_active_per_loan
  ON gauge_returns(loan_id) WHERE reversed_by_event_id IS NULL;
CREATE INDEX ix_gauge_returns_loan ON gauge_returns(loan_id);

CREATE TABLE tool_returns (
  id                   INTEGER PRIMARY KEY,
  loan_id              INTEGER NOT NULL REFERENCES loans(id) ON DELETE RESTRICT,
  qty                  INTEGER NOT NULL CHECK (qty > 0),
  disposition          TEXT    NOT NULL CHECK (disposition IN ('GOOD', 'WORN_SCRAPPED', 'CONSUMED')),
  returned_at_ms       INTEGER NOT NULL,
  returned_by          INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  notes                TEXT,
  event_id             INTEGER NOT NULL UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  reversed_by_event_id INTEGER UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  CHECK (reversed_by_event_id IS NULL OR reversed_by_event_id <> event_id)
) STRICT;

CREATE INDEX ix_tool_returns_loan ON tool_returns(loan_id, id);
CREATE INDEX ix_tool_returns_active ON tool_returns(loan_id) WHERE reversed_by_event_id IS NULL;

CREATE TABLE calibration_records (
  id                    INTEGER PRIMARY KEY,
  gauge_id              TEXT    NOT NULL REFERENCES gauges(id) ON DELETE RESTRICT,
  origin                TEXT    NOT NULL DEFAULT 'LIVE' CHECK (origin IN ('LIVE', 'SEED')),
  sent_at_ms            INTEGER NOT NULL,
  sent_by               INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  returned_at_ms        INTEGER,
  result                TEXT    CHECK (result IS NULL OR result IN ('PASS', 'FAIL')),
  result_recorded_by    INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  result_event_id       INTEGER UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  new_calibrated_until  TEXT    CHECK (
                          new_calibrated_until IS NULL
                          OR new_calibrated_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                        ),
  notes                 TEXT,
  sent_event_id         INTEGER NOT NULL UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT,
  CHECK (
    (origin = 'LIVE' AND sent_by IS NOT NULL)
    OR (origin = 'SEED' AND sent_by IS NULL)
  ),
  CHECK ((returned_at_ms IS NULL) = (result IS NULL)),
  CHECK ((returned_at_ms IS NULL) = (result_recorded_by IS NULL)),
  CHECK ((returned_at_ms IS NULL) = (result_event_id IS NULL)),
  CHECK (returned_at_ms IS NULL OR returned_at_ms >= sent_at_ms),
  CHECK (
    (result IS NULL AND new_calibrated_until IS NULL)
    OR (result = 'PASS' AND new_calibrated_until IS NOT NULL)
    OR (result = 'FAIL' AND new_calibrated_until IS NULL)
  )
) STRICT;

CREATE UNIQUE INDEX ux_calibration_open_per_gauge
  ON calibration_records(gauge_id) WHERE result IS NULL;
CREATE INDEX ix_calibration_gauge ON calibration_records(gauge_id, sent_at_ms);

CREATE TABLE explanations (
  id              INTEGER PRIMARY KEY,
  loan_id         INTEGER NOT NULL REFERENCES loans(id) ON DELETE RESTRICT,
  reason          TEXT    NOT NULL CHECK (length(trim(reason)) > 0),
  note            TEXT,
  explained_at_ms INTEGER NOT NULL,
  explained_by    INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_id        INTEGER NOT NULL UNIQUE REFERENCES audit_events(id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX ix_explanations_loan ON explanations(loan_id, explained_at_ms, id);

CREATE TRIGGER trg_explanations_no_update
BEFORE UPDATE ON explanations
BEGIN
  SELECT RAISE(ABORT, 'explanations are append-only');
END;

CREATE TRIGGER trg_explanations_no_delete
BEFORE DELETE ON explanations
BEGIN
  SELECT RAISE(ABORT, 'explanations are append-only');
END;

CREATE TRIGGER trg_explanations_open_loan_guard
BEFORE INSERT ON explanations
WHEN NOT EXISTS (
  SELECT 1 FROM loans WHERE id = NEW.loan_id AND status = 'OPEN'
)
BEGIN
  SELECT RAISE(ABORT, 'explanations require an open loan');
END;

-- ---------------------------------------------------------------------------
-- Idempotency and metadata
-- ---------------------------------------------------------------------------

CREATE TABLE idempotency_keys (
  id                INTEGER PRIMARY KEY,
  actor_user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key   TEXT    NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  action            TEXT    NOT NULL CHECK (length(trim(action)) > 0),
  request_fingerprint TEXT  NOT NULL,
  response_status   INTEGER NOT NULL CHECK (response_status BETWEEN 100 AND 599),
  response_json     TEXT    NOT NULL CHECK (json_valid(response_json)),
  created_at_ms     INTEGER NOT NULL,
  UNIQUE (actor_user_id, idempotency_key)
) STRICT;

CREATE INDEX ix_idempotency_created ON idempotency_keys(created_at_ms);

CREATE TABLE app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- ---------------------------------------------------------------------------
-- Structural guards (kept in the schema so bad rows cannot bypass the service)
-- ---------------------------------------------------------------------------

CREATE TRIGGER trg_loans_item_exists_insert
BEFORE INSERT ON loans
WHEN (
  NEW.kind = 'GAUGE'
  AND NOT EXISTS (SELECT 1 FROM gauges WHERE id = NEW.item_id)
) OR (
  NEW.kind = 'TOOL'
  AND NOT EXISTS (SELECT 1 FROM tools WHERE id = NEW.item_id)
)
BEGIN
  SELECT RAISE(ABORT, 'loan item does not exist for its kind');
END;

CREATE TRIGGER trg_loans_identity_immutable
BEFORE UPDATE OF kind, item_id, operator_badge, job_id, qty_issued, issued_at_ms, origin, issued_by, fulfilled_reservation_id ON loans
WHEN NEW.kind IS NOT OLD.kind
  OR NEW.item_id IS NOT OLD.item_id
  OR NEW.operator_badge IS NOT OLD.operator_badge
  OR NEW.job_id IS NOT OLD.job_id
  OR NEW.qty_issued IS NOT OLD.qty_issued
  OR NEW.issued_at_ms IS NOT OLD.issued_at_ms
  OR NEW.origin IS NOT OLD.origin
  OR NEW.issued_by IS NOT OLD.issued_by
  OR NEW.fulfilled_reservation_id IS NOT OLD.fulfilled_reservation_id
BEGIN
  SELECT RAISE(ABORT, 'loan identity fields are immutable');
END;

CREATE TRIGGER trg_gauge_returns_open_loan_guard
BEFORE INSERT ON gauge_returns
WHEN NOT EXISTS (
  SELECT 1 FROM loans WHERE id = NEW.loan_id AND kind = 'GAUGE' AND status = 'OPEN'
)
BEGIN
  SELECT RAISE(ABORT, 'gauge return requires an open gauge loan');
END;

CREATE TRIGGER trg_tool_returns_open_loan_guard
BEFORE INSERT ON tool_returns
WHEN NOT EXISTS (
  SELECT 1 FROM loans WHERE id = NEW.loan_id AND kind = 'TOOL' AND status = 'OPEN'
)
BEGIN
  SELECT RAISE(ABORT, 'tool return requires an open tool loan');
END;

CREATE TRIGGER trg_tool_returns_qty_guard
BEFORE INSERT ON tool_returns
WHEN NEW.qty > (
  SELECT l.qty_issued - COALESCE((
    SELECT SUM(tr.qty)
    FROM tool_returns tr
    WHERE tr.loan_id = NEW.loan_id AND tr.reversed_by_event_id IS NULL
  ), 0)
  FROM loans l
  WHERE l.id = NEW.loan_id
)
BEGIN
  SELECT RAISE(ABORT, 'tool return exceeds remaining issued quantity');
END;
