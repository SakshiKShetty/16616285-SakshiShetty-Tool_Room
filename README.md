# Tool Room Gauge & Cutting-Tool Manager

Q3 assessment project for Unit-2's tool crib: a LAN-only app for serialized measuring gauges and counted consumable cutting tools, with a keyboard-wedge barcode scanner, a hard calibration gate, reservations, shift reconciliation and a tamper-evident audit trail.

> **Status:** runtime foundation, staff authentication and **gauge issue/return** implemented and verified. Cutting tools, calibration result recording, reservation creation, shift reconciliation and undo are not implemented yet.

## What exists now

- A zero-dependency Node.js 22 server (`node:http`) serving a small local staff page and JSON `/api/*` routes.
- **Staff authentication:** `POST /api/auth/login` verifies username + PIN against the stored salted scrypt hash, creates an opaque server-side session and sets an HttpOnly cookie. `GET /api/auth/me` restores the session after a page refresh. `POST /api/auth/logout` revokes it and clears the cookie.
- **Server-side roles:** the `keeper`, `supervisor` and `quality` role matrix lives in `src/auth/rbac.js`; role is resolved from the database session on every protected request, never from client headers.
- **Gauge issue/return (keeper and supervisor only):**
  - Select an operator by badge or name (`GET /api/operators?query=...`; exact match for issuing, candidates shown for partial lookup). Inactive operators are blocked with `409 operator_inactive`; returns from inactive borrowers are still accepted.
  - Issue by gauge ID or serial, case/space/hyphen insensitive (`G-005`, `hg0150`, `VC2231`, `mm 0412`). Expired gauges are refused with `409 gauge_expired`; due-today gauges issue with a `DUE_TODAY` warning; due-soon issues with `DUE_SOON`.
  - One open gauge loan is enforced by `BEGIN IMMEDIATE` plus the partial unique index; a double issue gets `409 gauge_unavailable` with the current custody.
  - Reservations are honoured: other operators are blocked (`gauge_reserved`), the named holder can only claim inside the window (`reservation_not_started` before it), the reservation's job is applied automatically, wrong-job claims get `reservation_job_mismatch`, and a claim marks the reservation `FULFILLED`.
  - Returns identify the gauge's open loan and accept `INTACT` or `DAMAGED`: intact goes back to `IN_TOOL_ROOM` (an active reservation keeps holding it), damaged goes to `QUARANTINED` and cancels any active reservation. Returns are accepted even if the gauge is expired or the borrower is inactive.
  - Every accepted issue/return and every business refusal appends to the hash-chained audit trail (`GAUGE_ISSUED`, `GAUGE_RETURNED`, `GAUGE_ISSUE_REJECTED`, `GAUGE_RETURN_REJECTED`, plus reservation fulfilment/cancellation/expiry events). Seeded loans are preserved: original rows keep their IDs, operators, jobs and issue times; returns only close them.
- **Minimal UI:** `GET /` serves a vanilla HTML/CSS/ES-module page. Keeper/supervisor see operator lookup, issue form, return form and a live gauge register; quality sees a read-only access summary. Log out is available to all.
- SQLite schema v1 via built-in `node:sqlite`: `STRICT` tables, foreign keys, partial unique indexes, structural guards and append-only audit triggers.
- One-time, transactional seed of the candidate brief's sample users, operators, jobs, gauges, cutting tools, open loans, reservations and the open G-007 calibration record.
- Node's built-in test suite: **24 tests** covering schema, seeding, clock, server/restart, auth/sessions/roles, UI assets and gauge edge cases (G-001, G-003, G-004, concurrency and validation).

## Run it

Prerequisite: Node.js ≥ 22.13 (verified on **Node v22.20.0**). There are **no npm dependencies**, so do not run `npm install`.

From the project root:

```powershell
cd C:\Users\HP\Downloads\ToolRoom
node src/server.js
```

This is the exact verified start command. The server listens on `0.0.0.0:3000` by default. Open the sign-in page at **http://localhost:3000/** (or `http://<tool-room-pc-ip>:3000/` from another LAN PC).

On this Windows machine `npm start` can be blocked because PowerShell script execution is disabled for `npm.ps1`; `node src/server.js` avoids that policy and `npm.cmd start` is the npm-script equivalent. Stop the server with `Ctrl+C`.

On first start the server creates `data/toolroom.db`, applies schema v1 and seeds it once. Later starts reuse the file, report `seed already present`, and do not reseed.

### Staff accounts

| Staff | Username | PIN | Role |
|---|---|---|---|
| Lakshmi | `lakshmi` | `1111` | keeper |
| Ramesh | `ramesh` | `3333` | supervisor |
| Devraj | `devraj` | `4444` | quality |

Usernames are case-insensitive; PINs are compared exactly against the stored hashes. These demo PINs are documented for assessment use only. Operators (Ravi, Meena, Karthik) do not log in.

### Session behaviour

- Cookie name `toolroom_session`: `Path=/`, `HttpOnly`, `SameSite=Strict`, `Max-Age=43200` (12 hours). `Secure` is omitted because the LAN app runs on plain HTTP.
- Only a SHA-256 hash of the random 256-bit session token is stored in `sessions`; the raw token exists only in the cookie.
- The session is resolved from SQLite on every `/api/auth/me` or protected request, so it survives page refreshes and server restarts inside the 12-hour idle window. Idle expiry is sliding; expired sessions are deleted.
- Logging out deletes the session row and sends `Max-Age=0`. Reusing the old cookie then returns `401`.

### API routes currently available

| Method and path | Access | Purpose |
|---|---|---|
| `GET /api/health` | public | Service, business clock, schema and seed status. |
| `POST /api/auth/login` | public | JSON `{ "username": "...", "pin": "..." }`; sets the session cookie. |
| `GET /api/auth/me` | authenticated (any staff role) | Current user, role, server-approved permissions and session expiry; refreshes the cookie. |
| `POST /api/auth/logout` | cookie-based, idempotent | Revokes the session if present and clears the cookie. |
| `GET /api/operators?query=...` | keeper, supervisor (`window.operate`) | Look up operators by badge or name; returns active flag and exit date. |
| `GET /api/gauges` | all staff (`view.operations`) | Gauge register with calibration flag, open loan and active reservation. |
| `POST /api/gauges/issue` | keeper, supervisor (`window.operate`) | JSON `{ "operator": "B-0101 or Ravi", "code": "G-005 or HG0150", "job": "optional J-5501" }`. |
| `POST /api/gauges/return` | keeper, supervisor (`window.operate`) | JSON `{ "code": "G-004", "condition": "INTACT or DAMAGED", "notes": "optional" }`. |
| `GET /` and static assets | public | Staff page and gauge window UI (`/`, `/css/app.css`, `/js/app.js`). |

All other `/api/*` paths return JSON `404`. No cutting-tool or other operational routes exist yet. Role guards protect every gauge route (quality can view the register but receives `403` for operator lookup, issue and return).

### Initialize and verify the database directly

The server does this automatically, but the standalone command is:

```powershell
node scripts/init-db.js
```

It prints the seeded rows, counts, PIN-hash verification and audit-chain result. It is safe to run repeatedly. After logins exist, `seedAuditEvents` stays 8 while total `auditEvents` grows; both are shown and the chain must remain valid. To start from a completely empty demo database, stop the server and remove `data/toolroom.db`, `data/toolroom.db-wal` and `data/toolroom.db-shm` (destructive), then run the command again.

### Tests

```powershell
node --test
```

Last verified result: **24 tests, 24 passed, 0 failed** (`auth.test.js`, `db.test.js`, `gauges.test.js`, `seed.test.js`, `server.test.js`).

### Configuration

All settings have defaults; environment variables are optional. `node --env-file=.env src/server.js` can load a copy of `.env.example` without any package.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port (`0` picks a free port, used by tests). |
| `HOST` | `0.0.0.0` | Bind address for LAN access. |
| `TOOLROOM_DB` | `./data/toolroom.db` | SQLite file path; `:memory:` is supported for tests. |
| `TOOLROOM_NOW` | `2026-11-10T09:00:00+05:30` | Injected business clock. Use `live` for real time or an ISO timestamp with offset. |

## Verified output

Startup command `node src/server.js` prints:

```text
[toolroom] listening on http://0.0.0.0:3000
[toolroom] health: http://localhost:3000/api/health
[toolroom] database: C:\Users\HP\Downloads\ToolRoom\data\toolroom.db (schema v1, seed v1, seed already present)
[toolroom] audit chain: ok (8 events); clock: fixed 2026-11-10T09:00:00.000+05:30
```

The `8 events` count is the freshly seeded total; it grows as login/logout events are appended while the chain stays `ok`. Node also prints its standard `ExperimentalWarning: SQLite is an experimental feature and might change at any time` on stderr.

`GET http://localhost:3000/api/health` returns:

```json
{
  "status": "ok",
  "service": "toolroom",
  "clock": {
    "mode": "fixed",
    "now": "2026-11-10T09:00:00.000+05:30",
    "today": "2026-11-10"
  },
  "database": {
    "connected": true,
    "schemaVersion": 1,
    "seeded": true,
    "seedVersion": "1"
  }
}
```

Live login/logout smoke check against `http://127.0.0.1:3000`:

```text
GET / -> 200 text/html; charset=utf-8
lakshmi: login=200 role=keeper (matches) refresh/me=200 logout=200 me_after_logout=401 cookieFlags=Path=/ HttpOnly SameSite=Strict Max-Age=43200
ramesh: login=200 role=supervisor (matches) refresh/me=200 logout=200 me_after_logout=401 cookieFlags=Path=/ HttpOnly SameSite=Strict Max-Age=43200
devraj: login=200 role=quality (matches) refresh/me=200 logout=200 me_after_logout=401 cookieFlags=Path=/ HttpOnly SameSite=Strict Max-Age=43200
wrong PIN: status=401
```

Role restrictions are verified by `auth.test.js`: keeper/supervisor pass a `window.operate` route while quality gets `403`; only quality passes `calibration.record`; all three pass `calibration.send`; no role passes `override.expiry`; unauthenticated requests get `401`; a logged-out cookie is rejected.

Gauge edge-case smoke check on a fresh temporary database (`http://127.0.0.1:3000`):

```text
G-003 return=intact -> 200 (IN_TOOL_ROOM); issue Ravi -> 201 warnings=DUE_TODAY; double-issue Meena -> 409 gauge_unavailable
G-001 return=intact -> 200 (IN_TOOL_ROOM, warnings=CALIBRATION_EXPIRED); reissue Ravi -> 409 gauge_expired
G-004 return=intact -> 200 (IN_TOOL_ROOM, hold=B-0102); issue Ravi -> 409 gauge_reserved
G-003 issue to inactive Karthik -> 409 operator_inactive
```

`gauges.test.js` additionally verifies: G-004's reservation holder claims inside the 2026-11-11 06:00–10:00 window with `DUE_TODAY` warning and the reserved job auto-applied; a damaged G-004 return quarantines it and cancels Meena's reservation; two simultaneous G-005 issues produce one `201` and one `409`; G-003 flips from due-today to expired at 00:00 IST on 2026-11-11; and every refusal/action keeps the 8 seed loans and the hash chain intact.

## Seeded sample data

The seed is applied once and marked in `app_meta.seed_version`; the default business clock is `2026-11-10T09:00:00+05:30` (IST).

- **Staff:** Lakshmi (keeper, PIN 1111), Ramesh (supervisor, PIN 3333), Devraj (quality, PIN 4444). PINs are stored only as salted scrypt hashes.
- **Operators:** Ravi `B-0101` active, Meena `B-0102` active, Karthik `B-0103` inactive since `2026-10-10`.
- **Jobs:** `J-5501` (M05, PN-20417), `J-5502` (M09, PN-20533), `J-5503` (M17, PN-20417).
- **Gauges:** G-001 (serial VC-2231, cal 2026-11-08, ISSUED), G-002 (MM-0412, 2026-11-28, IN_TOOL_ROOM), G-003 (MM-0413, 2026-11-10, ISSUED), G-004 (BG-0077, 2026-11-11, ISSUED), G-005 (HG-0150, 2026-12-20, IN_TOOL_ROOM), G-007 (DI-0932, 2026-12-05, OUT_FOR_CALIBRATION). G-006 is absent as in the brief.
- **Gauges out:** G-007 has an open calibration record sent on 2026-11-05 (date-only in the brief, stored at 09:00 IST).
- **Cutting tools:** T-101 on hand 10 (min 4), T-102 on hand 6 (min 3), T-103 on hand 40 (min 20), T-104 on hand 3 (min 2).
- **Open loans (4):** G-001 → B-0102 (no job, out 2026-11-07 14:10 IST); G-003 → B-0103 (inactive borrower, no job, out 2026-11-04 06:15 IST); G-004 → B-0101, J-5502 (out 2026-11-10 06:30 IST); T-101 qty 2 outstanding → B-0101, J-5501 (out 2026-11-10 07:00 IST).
- **Reservations (2, both ACTIVE):** G-002 for B-0102/J-5503 on 2026-11-11 06:00–14:00 IST; G-004 for B-0102/J-5502 on 2026-11-11 06:00–10:00 IST.
- **Seed counts:** 3 users, 3 operators, 3 jobs, 6 gauges, 4 tools, 4 open loans, 2 active reservations, 1 open calibration record, 8 seed audit events (total audit events also 8 immediately after seeding, then grows with activity).

Interpretation choices (T-101 stock 12 less 2 open = 10 on hand; T-104's earlier returned unit is already included in 3 on hand and has no fabricated dated loan; historical issuers/creators were not given, so seed rows carry `origin=SEED` with no staff actor) are recorded in [ASSUMPTIONS.md](ASSUMPTIONS.md) §A-08, §4 and §5.

## Project structure

```text
ToolRoom/
├── README.md
├── DESIGN.md
├── ASSUMPTIONS.md
├── DECISIONS.md
├── PROMPTS.md
├── package.json                 # scripts + engines only; no dependencies
├── .env.example
├── .gitignore
├── data/                        # runtime DB is ignored; .gitkeep is tracked
├── public/
│   ├── index.html               # staff page shell
│   ├── css/app.css              # login + gauge window styles
│   └── js/app.js                # login, session restore, logout, gauge issue/return UI
├── scripts/
│   └── init-db.js               # initialize + verify + print seed snapshot
├── src/
│   ├── server.js                # entry point, startup/shutdown, HTTP listen
│   ├── app.js                   # async router: health, auth, static files, RBAC guard
│   ├── config.js                # env loading and validation
│   ├── clock.js                 # injected business clock and IST formatting
│   ├── auth/
│   │   ├── pin.js               # salted scrypt PIN hash/verify
│   │   ├── cookies.js           # session cookie parse/serialize helpers
│   │   ├── rbac.js              # keeper/supervisor/quality permission matrix + guard
│   │   └── service.js           # login, session lookup/sliding expiry, logout, audit
│   ├── http/
│   │   ├── body.js              # bounded JSON body parser + HttpError
│   │   └── static.js            # safe local static file serving + security headers
│   ├── domain/
│   │   ├── codes.js             # code/name normalisation, operator/gauge/job resolution
│   │   ├── calibration.js       # inclusive calibrated_until, DUE_TODAY/DUE_SOON/EXPIRED
│   │   └── gauges.js            # gauge register, issue, return, reservation claim/hold, audit
│   └── db/
│       ├── connection.js        # node:sqlite open, PRAGMAs, BEGIN IMMEDIATE helper
│       ├── schema.sql           # tables, indexes, triggers (schema v1)
│       ├── migrate.js           # one-time schema application via user_version
│       ├── audit.js             # canonical JSON, hash chain append/verify
│       ├── seed.js              # one-time transactional seed (version 1)
│       └── init.js              # migrate + seed + audit-chain verification
└── test/
    ├── auth.test.js             # login/logout, sessions, role restrictions, UI assets
    ├── db.test.js
    ├── gauges.test.js           # gauge register, G-001/G-003/G-004, concurrency, audit
    ├── seed.test.js
    └── server.test.js
```

Planned for later commits (not present yet): cutting-tool domain/API, calibration result recording, reservation creation/cancel UI, shift reconciliation, audit viewer, undo, Windows boot auto-start scripts and an explicit demo reset script.

## Documentation

| File | Purpose |
|---|---|
| [DESIGN.md](DESIGN.md) | 1–2 page design: stakeholder conflict rulings, architecture, invariants and edge cases. |
| [ASSUMPTIONS.md](ASSUMPTIONS.md) | Interpretation assumptions, BR-01–BR-24 business rules, EC-01–EC-23 edge cases and seed snapshot. |
| [DECISIONS.md](DECISIONS.md) | "What works / What partly works / What I did not do", ADRs and AI-error log. |
| [PROMPTS.md](PROMPTS.md) | Chronological, verbatim record of every prompt sent to the AI. |

The final typed design write-up required by the brief must be written by the candidate in their own words; it is not generated by the AI.
