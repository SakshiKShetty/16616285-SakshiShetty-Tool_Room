# Tool Room Gauge & Cutting-Tool Manager

Q3 assessment project for Unit-2's tool crib: a LAN-only app for serialized measuring gauges and counted consumable cutting tools, with a keyboard-wedge barcode scanner, a hard calibration gate, reservations, shift reconciliation and a tamper-evident audit trail.

> **Status:** runtime foundation and staff authentication implemented and verified. The Node 22 server, SQLite schema v1, one-time sample seed, staff login/logout and server-side role guards are in place. Operational business features (scan, issue/return, reservations, calibration, reconciliation) are not implemented yet.

## What exists now

- A zero-dependency Node.js 22 server (`node:http`) serving a small local login page and JSON `/api/*` routes.
- **Staff authentication:** `POST /api/auth/login` verifies username + PIN against the stored salted scrypt hash, creates an opaque server-side session and sets an HttpOnly cookie. `GET /api/auth/me` restores the session after a page refresh. `POST /api/auth/logout` revokes it and clears the cookie.
- **Server-side roles:** the `keeper`, `supervisor` and `quality` role matrix lives in `src/auth/rbac.js`; the app resolves identity and role from the database session on every protected request and never trusts client headers for role claims.
- **Minimal UI:** `GET /` serves a vanilla HTML/CSS/ES-module page with a sign-in form, a signed-in summary of server-approved access, and a Log out button. It intentionally has no operational features yet.
- SQLite schema v1 via built-in `node:sqlite`: `STRICT` tables, foreign keys, partial unique indexes, structural guards and append-only audit triggers.
- One-time, transactional seed of the candidate brief's sample users, operators, jobs, gauges, cutting tools, open loans, reservations and the open G-007 calibration record.
- A hash-chained audit trail; seed events (`SYSTEM_SEED`), successful logins/logouts and failed logins are appended without ever recording a PIN.
- Node's built-in test suite: **15 tests** covering schema, guards, seeding, clock, server/restart, all three login accounts, session persistence/expiry, logout, role restrictions and UI assets.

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
| `GET /` and static assets | public | Minimal staff sign-in page (`/`, `/css/app.css`, `/js/app.js`). |

All other `/api/*` paths return JSON `404`. No operational business route exists yet. Role guards are wired into the router for future routes and are exercised in tests using injected permission-protected routes; no test routes are registered in production.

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

Last verified result: **15 tests, 15 passed, 0 failed** (`auth.test.js`, `db.test.js`, `seed.test.js`, `server.test.js`).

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
│   ├── index.html               # minimal staff sign-in shell
│   ├── css/app.css
│   └── js/app.js                # login / session restore / logout UI logic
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
    ├── seed.test.js
    └── server.test.js
```

Planned for later commits (not present yet): `src/domain/` and expanded `src/api/` for operational business rules, `scripts/start-toolroom.ps1` and `install-startup.ps1` for Windows boot auto-start, and `scripts/reset-demo.js` for an explicit demo reset.

## Documentation

| File | Purpose |
|---|---|
| [DESIGN.md](DESIGN.md) | 1–2 page design: stakeholder conflict rulings, architecture, invariants and edge cases. |
| [ASSUMPTIONS.md](ASSUMPTIONS.md) | Interpretation assumptions, BR-01–BR-24 business rules, EC-01–EC-23 edge cases and seed snapshot. |
| [DECISIONS.md](DECISIONS.md) | "What works / What partly works / What I did not do", ADRs and AI-error log. |
| [PROMPTS.md](PROMPTS.md) | Chronological, verbatim record of every prompt sent to the AI. |

The final typed design write-up required by the brief must be written by the candidate in their own words; it is not generated by the AI.
