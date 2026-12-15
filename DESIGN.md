# Design — Tool Room Gauge & Cutting-Tool Manager

**Status:** design baseline; the runtime foundation, staff login/logout with server-side role guards, and gauge issue/return (including reservation-aware issuing) are implemented. Cutting tools and the remaining operational features are still pending. Detailed rules and edge cases are in [ASSUMPTIONS.md](ASSUMPTIONS.md); choices and trade-offs are in [DECISIONS.md](DECISIONS.md).

## 1. Context and slice

Unit-2's crib runs on one LAN-only PC with a keyboard-wedge scanner; supervisors and quality use the same app from other LAN PCs. Data must survive power cuts with no cloud, runtime AI or external calls.

**In the 90-minute slice:** PIN login and roles; badge/name/code resolution; gauge and counted-tool issue/return; calibration send/PASS/FAIL with job recall; reservations; reconciliation with explanations; append-only audit and compensating undo; seed data as given; tests and startup steps.

**Out of scope:** operator logins, purchasing, label printing, shift calendars, vendor integration, lost-stock write-off, repairs, multi-crib tenancy and Docker.

## 2. Stakeholder conflicts and rulings

| Tension | Ruling |
|---|---|
| **Lakshmi** would issue a gauge a day late; **Devraj** says an expired gauge is a hard non-conformance. | Quality wins; no override. `calibrated_until` is valid through that date in IST and expired from 00:00 the next day. Expired issues are refused and logged; due-today/≤7-day gauges may issue but are flagged. Expiry after issue keeps the loan and raises an overdue alert and recall. |
| **Lakshmi** needs fast returns and undo; **Ramesh** wants no stale custody; **Devraj** forbids silent edits. | Returns are never blocked, even for expired gauges or inactive borrowers. New issues need an active operator. Seeded bad loans are preserved and flagged. Each open loan must be returned or explained (actor, reason, time) at shift end; explanation leaves custody open. Undo is a compensating event, never edit/delete. |
| **Ramesh** wants tomorrow's gauge protected; walk-ins want any free gauge. | A reservation is a hard hold for one active operator and job. From creation it blocks others; only the holder can claim inside `[from, to)`, which fulfils it, or it expires at `to`. G-004 stays issued until returned. |
| **Devraj** needs every job a failed gauge touched; **Lakshmi** wants scan badge, scan item, done. | Issue needs active operator + item; job is optional on issues and required for reservations. A missing job shows as **unattributed** in recall, never guessed. |
| **Ramesh** needs a backup for Lakshmi. | Keeper and supervisor share window powers; quality owns calibration results and compliance views. No role has an expiry override. |

## 3. Architecture

- **Modular monolith:** Node.js 22 `node:http` serves `/api/*` and static files from `public/`. No framework, npm runtime dependencies, bundler, CDN or outbound request.
- **Storage:** built-in `node:sqlite` (`DatabaseSync`) at `data/toolroom.db`, with WAL, `synchronous=FULL`, foreign keys and `busy_timeout`. Each write is a short `BEGIN IMMEDIATE` transaction that updates projections and appends audit atomically.
- **Tables:** users/sessions, operators/jobs, gauges/tools, loans and returns, reservations, calibration records, explanations, audit events and idempotency keys. Projections: gauge status, tool on-hand, loan open quantity, reservation status.
- **Time:** one injected server clock supplies decisions and timestamps. Demo default is `2026-11-10T09:00:00+05:30`; `TOOLROOM_NOW=live` uses real time. Browser clocks are never trusted.
- **Browser and access:** vanilla HTML/CSS/ES modules; one always-focused scan box with inline fallbacks for operator name and codes. Staff PINs are salted scrypt hashes with HttpOnly, SameSite=Strict sessions in SQLite; operators never log in. The server re-checks role, state, date and stock on every action.
- **Power cuts:** SQLite is durable and transactions atomic. A Windows Task Scheduler task (Docker not used) runs `node src/server.js` at boot; no correctness depends on an in-memory timer.

## 4. Invariants, concurrency and undo

- **Calibration:** expired (`calibrated_until < today`, IST) gauges cannot be issued or reserved; today is valid and due flags cover 0–7 days. In-room expired gauges may be sent for calibration; PASS requires a new date on or after today.
- **Gauge state:** `IN_TOOL_ROOM`, `ISSUED`, `OUT_FOR_CALIBRATION` or `QUARANTINED`; "reserved" is an overlay. A damaged return becomes `QUARANTINED`; PASS becomes `IN_TOOL_ROOM`; FAIL stays quarantined and exposes affected jobs.
- **Concurrency:** partial unique indexes allow one open gauge loan and one `ACTIVE` reservation per gauge. A command re-reads state inside `BEGIN IMMEDIATE`, then writes loan/status/audit atomically; a losing concurrent issue gets `409` with the existing custody.
- **Counted tools:** positive integer quantity. Issue uses `UPDATE tools SET on_hand = on_hand - ? WHERE item_id = ? AND on_hand >= ?`; zero rows means insufficient stock. Return lines are `GOOD` (restock), `WORN_SCRAPPED` or `CONSUMED` (no restock). Accounted ≤ issued; open = issued − accounted. Low stock (`on_hand <= min_qty`) warns, never blocks while stock exists.
- **Reservations:** keeper/supervisor create one for an active operator and job on a non-expired in-room or issued gauge, with `from < to`, `from >= now`, and window end not after calibration. Stale holds expire lazily before checks, so power cuts leave no dead hold. Claims check holder, active operator, window and issueability.
- **Audit and undo:** every accepted action and consequential refusal (expired, inactive, double issue) is appended. Triggers block `UPDATE`/`DELETE` on `audit_events`; a SHA-256 chain is verifiable. A reversal references the original at most once and is allowed only for the latest safe action with no dependent later state and valid stock/state; otherwise it is refused with a reason. Nothing changes silently.
- **Explanation:** keeper/supervisor append reason and time; it counts as explained at shift end without changing custody, quantity, holds or calibration.

## 5. Critical edge cases

- **Seed custody anomalies:** G-001 stays open, expired-while-out, with the valid Nov 7 issue unchanged. G-003 is DUE TODAY on Nov 10 with inactive and post-exit flags, then overdue from 00:00 Nov 11. Both show **unattributed** jobs; returns are accepted, new issues to Karthik refused.
- **Reservations and calibration:** G-002 is in the room but held for B-0102/J-5503 (Nov 11 06:00–14:00). G-004 is issued to B-0101/J-5502 and reserved for B-0102/J-5502 (06:00–10:00), not auto-returned; if returned inside the window it is held for Meena, else the hold expires. G-007 is out for calibration, so not in custody or issueable.
- **Scanner and undo:** in-flight disable, 700 ms same-code suppression and idempotency keys absorb double-Enter. If a wrongly returned good drill was already reissued, reversing the return is refused rather than creating negative stock.
- **Seed meaning:** T-101's 12 is opening stock before its 2 open issues, so on-hand is 10; T-104 has 3 on hand and its earlier return is closed. G-006 is intentionally absent.

## 6. Definition of done

A fresh `npm start` creates and seeds the database once, serves the LAN UI with no install step, and survives restart without reseeding. Tests cover expiry, double-issue, double-submit, reservations, partial returns, inactive borrowers, audit verification, reversals and reconciliation. README gives exact run and boot-start steps.
