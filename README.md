# Tool Room Gauge & Cutting-Tool Manager

Q3 assessment project for Unit-2's tool crib: a LAN-only app for serialized measuring gauges and counted consumable cutting tools, with a keyboard-wedge barcode scanner, a hard calibration gate, reservations, shift reconciliation and a tamper-evident audit trail.

> **Status:** runtime foundation implemented. The Node 22 HTTP server, SQLite schema v1 and one-time sample seed are in place and verified. The UI, authentication endpoints and business operations are not implemented yet.

## What exists now

- A zero-dependency Node.js 22 server (`node:http`) with `GET /api/health`; every other route currently returns JSON `404`.
- SQLite schema v1 via built-in `node:sqlite`: `STRICT` tables, foreign keys, partial unique indexes, structural guards and append-only audit triggers.
- One-time, transactional seed of the candidate brief's sample users, operators, jobs, gauges, cutting tools, open loans, reservations and the open G-007 calibration record.
- A hash-chained audit trail for the seed (`SYSTEM_SEED`) with a startup verification check.
- Node's built-in test suite: 10 tests covering schema, guards, seeding, clock and server/restart behaviour.

## Run it

Prerequisite: Node.js ≥ 22.13 (verified on **Node v22.20.0**). There are **no npm dependencies**, so do not run `npm install`.

From the project root:

```powershell
cd C:\Users\HP\Downloads\ToolRoom
node src/server.js
```

This is the exact verified start command. The server listens on `0.0.0.0:3000` by default. Leave it running and check health in another terminal:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

On this Windows machine `npm start` can be blocked because PowerShell script execution is disabled for `npm.ps1`; `node src/server.js` avoids that policy and `npm.cmd start` is the npm-script equivalent. Stop the server with `Ctrl+C`.

On first start the server creates `data/toolroom.db`, applies schema v1 and seeds it once. Later starts reuse the file, report `seed already present`, and do not reseed.

### Initialize and verify the database directly

The server does this automatically, but the standalone command is:

```powershell
node scripts/init-db.js
```

It prints the seeded rows, counts, PIN-hash verification and audit-chain result. It is safe to run repeatedly. To start from a completely empty demo database, stop the server and remove `data/toolroom.db`, `data/toolroom.db-wal` and `data/toolroom.db-shm` (destructive), then run the command again.

### Tests

```powershell
node --test
```

Last verified result: **10 tests, 10 passed, 0 failed** (`db.test.js`, `seed.test.js`, `server.test.js`).

### Configuration

All settings have defaults; environment variables are optional. `node --env-file=.env src/server.js` can load a copy of `.env.example` without any package.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port (`0` picks a free port, used by tests). |
| `HOST` | `0.0.0.0` | Bind address for LAN access. |
| `TOOLROOM_DB` | `./data/toolroom.db` | SQLite file path; `:memory:` is supported for tests. |
| `TOOLROOM_NOW` | `2026-11-10T09:00:00+05:30` | Injected business clock. Use `live` for real time or an ISO timestamp with offset. |

## Verified output

Startup command `node src/server.js` printed:

```text
[toolroom] listening on http://0.0.0.0:3000
[toolroom] health: http://localhost:3000/api/health
[toolroom] database: C:\Users\HP\Downloads\ToolRoom\data\toolroom.db (schema v1, seed v1, seed already present)
[toolroom] audit chain: ok (8 events); clock: fixed 2026-11-10T09:00:00.000+05:30
```

Node also prints its standard `ExperimentalWarning: SQLite is an experimental feature and might change at any time` on stderr; this is expected for built-in `node:sqlite` on Node 22.

`GET http://localhost:3000/api/health` returned:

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
- **Counts:** 3 users, 3 operators, 3 jobs, 6 gauges, 4 tools, 4 open loans, 2 active reservations, 1 open calibration record, 8 audit events.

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
├── scripts/
│   └── init-db.js               # initialize + verify + print seed snapshot
├── src/
│   ├── server.js                # entry point, startup/shutdown, HTTP listen
│   ├── app.js                   # request handler; currently GET /api/health only
│   ├── config.js                # env loading and validation
│   ├── clock.js                 # injected business clock and IST formatting
│   ├── auth/
│   │   └── pin.js               # salted scrypt PIN hash/verify
│   └── db/
│       ├── connection.js        # node:sqlite open, PRAGMAs, BEGIN IMMEDIATE helper
│       ├── schema.sql           # tables, indexes, triggers (schema v1)
│       ├── migrate.js           # one-time schema application via user_version
│       ├── audit.js             # canonical JSON, hash chain append/verify
│       ├── seed.js              # one-time transactional seed (version 1)
│       └── init.js              # migrate + seed + audit-chain verification
└── test/
    ├── db.test.js
    ├── seed.test.js
    └── server.test.js
```

Planned for later commits (not present yet): `public/` for the vanilla UI, `src/domain/` and `src/api/` for business operations, `scripts/start-toolroom.ps1` and `install-startup.ps1` for Windows boot auto-start, and `scripts/reset-demo.js` for an explicit demo reset.

## Documentation

| File | Purpose |
|---|---|
| [DESIGN.md](DESIGN.md) | 1–2 page design: stakeholder conflict rulings, architecture, invariants and edge cases. |
| [ASSUMPTIONS.md](ASSUMPTIONS.md) | Interpretation assumptions, BR-01–BR-24 business rules, EC-01–EC-23 edge cases and seed snapshot. |
| [DECISIONS.md](DECISIONS.md) | "What works / What partly works / What I did not do", ADRs and AI-error log. |
| [PROMPTS.md](PROMPTS.md) | Chronological, verbatim record of every prompt sent to the AI. |

The final typed design write-up required by the brief must be written by the candidate in their own words; it is not generated by the AI.
