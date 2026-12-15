# Assumptions

**Status:** design phase only. These are the interpretations and rules the implementation will follow. Anything the brief leaves ambiguous is marked as an assumption so it can be challenged before code is written.

## 1. Interpretation assumptions

### A-01 — Time and "today"
- The brief fixes **2026-11-10 in IST** as "today" for the sample. Because real wall-clock time would break every sample label and reservation, the demo uses an injected business clock defaulting to **2026-11-10T09:00:00+05:30**. That time is after the latest seeded event (07:00) and before shift end.
- One server-side clock supplies every decision and timestamp; `TOOLROOM_NOW=live` uses real time for real use. A fixed demo clock can be changed with `TOOLROOM_NOW=<ISO timestamp>` and a restart; tests inject arbitrary times.
- IST is fixed at UTC+05:30 (no daylight saving). Calibration dates are date-only values; event times are instants displayed in IST. Browser locale, timezone and clock are never used for policy.

### A-02 — Calibration date boundary and flags
- `calibrated_until` is **inclusive through 23:59:59.999 IST on that date**. A gauge expires at 00:00 IST the next day. This matches the brief distinguishing G-001 (`2026-11-08`, "EXPIRED") from G-003 (`2026-11-10`, "DUE TODAY").
- `EXPIRED`: `calibrated_until < today`. `DUE TODAY`: equal to today. `DUE SOON`: 1–7 days ahead. `OK`: more than 7 days ahead. "Due within 7 days" includes day 0 (due today).
- An expired gauge is never issued and is not reserved. A due-today gauge **is valid and may be issued** with a prominent warning and no extra confirmation click; it becomes overdue while out if it is not returned or recalibrated before midnight. If quality later decides day 0 must also be blocked, only the issue predicate changes.

### A-03 — Gauge states and calibration
- A gauge has exactly one physical status: `IN_TOOL_ROOM`, `ISSUED`, `OUT_FOR_CALIBRATION` or `QUARANTINED`. A reservation is a separate overlay and is never a physical status.
- Operator returns close a gauge loan as `INTACT` (→ `IN_TOOL_ROOM`) or `DAMAGED` (→ `QUARANTINED`). "Returned calibrated" in the brief is handled by the calibration flow, not as an operator-return condition.
- Sending for calibration is allowed from `IN_TOOL_ROOM` (even if expired) or `QUARANTINED`, with no open loan and no active reservation. It sets `OUT_FOR_CALIBRATION` and opens a calibration record. G-007 starts with an open record sent 2026-11-05.
- Only quality records a calibration result. `PASS` requires a new `calibrated_until >= today`, closes the calibration record, updates the date and sets `IN_TOOL_ROOM`. `FAIL` leaves the gauge `QUARANTINED` and exposes impacted jobs immediately. A quarantined gauge may later be sent again for calibration.
- When a gauge becomes `QUARANTINED`, any `ACTIVE` reservation for it is automatically `CANCELLED` with a system audit event. Calibration results are never edited in place; a wrong result needs a later calibration record.

### A-04 — Operators, names and jobs
- Karthik (`B-0103`) is inactive because `active=0`; his exit date `2026-10-10` is used only for the "issued after exit" flag (IST issue date later than exit date). Inactive operators can never receive a new issue, but their historical loans remain visible and returnable.
- Manual fallback accepts a badge or a full name, case-insensitive with collapsed spaces. A unique match selects that operator; multiple matches show choices and never auto-select; no match is an error. No partial/fuzzy guessing for asset codes.
- Job is optional on a walk-in issue (fast path stays badge → item) and required for a reservation. Only existing job IDs are accepted; jobs are not tied to one operator or machine. A loan with no job is labelled **unattributed** in quality views.

### A-05 — Code normalisation
- Input is trimmed, uppercased and stripped of all non-alphanumeric characters; leading zeros are kept. Matching is exact against normalised aliases: item ID, gauge serial, operator badge and job ID. Do not use edit distance or prefix matching for asset/job codes.
- Examples: `g001` → `G-001`; `VC2231` → `G-001` via serial `VC-2231`; `mm 0412` → `G-002`; `BG0077` → `G-004`; `T101` → `T-101`; `B0101` → `B-0101`; `j 5501` → `J-5501`.
- If one normalised string resolves to more than one distinct entity across alias types, reject it as ambiguous and ask for the canonical code. Alias collisions are checked when data changes; none exist in the seed.

### A-06 — Scanner and screen behaviour
- A keyboard-wedge scanner types the code and Enter into the same handler as manual typing. The scan box is refocused after every action and error; there is no page navigation for issue or return.
- **Issue mode:** an operator badge/name sets the active operator; scanning an item issues immediately. Qty defaults to 1 and is set in a keyboard-reachable qty field for counted tools (gauges always qty 1). Job is an optional inline field. **Return mode:** scanning an item finds its open loan; the inline panel defaults to `INTACT` / all remaining `GOOD` and can be submitted with Enter, or changed for damaged/worn/consumed and partial quantities. With several open loans for the same tool, the panel lists borrowers/jobs instead of guessing.
- Submitting disables the scan input until the response returns. The same normalised code is suppressed for 700 ms after submission to absorb scanner double-Enter. Each submitted action carries a client-generated idempotency key; a transport retry reuses it.
- Manual fallbacks (operator name, faded code, optional job) are inline fields on the same screen. Jobs and operators are never chosen by free-text guessing.

### A-07 — Reservation semantics
- A reservation is a hard hold for one active operator and one job. It is created only by keeper/supervisor for a gauge that is `IN_TOOL_ROOM` (not expired) or currently `ISSUED` (not expired), with `from < to`, `from >= now`, and `to`'s IST date `<= calibrated_until`.
- A reservation holds the gauge from **creation**, not only from `from`: nobody else can be issued it while the reservation is active. The holder may claim it only when `from <= now < to`, while the gauge is issueable; the reservation's job is used automatically and the reservation becomes `FULFILLED`.
- At most one `ACTIVE` reservation may exist per gauge. Unclaimed reservations become `EXPIRED` at `to`; this is evaluated lazily before every read/write and by a periodic sweep, so correctness survives restarts. Keeper/supervisor can `CANCEL` an active reservation. Cancelled/expired reservations are not reversible; create a new one.
- Reserving an issued gauge creates no loan and does not return it. If G-004 is still out at its window it cannot be claimed; if it is returned intact inside the window it is held for the reserver. Rescheduling is cancel + create. Reservations are for gauges only; counted tools are not reserved in this slice.

### A-08 — Counted-tool stock and returns
- The brief's `Stock` column is the baseline quantity before open issues are deducted, not an additional on-hand figure. T-101 (stock 12, 2 open issued) therefore has **10 on hand** and 2 outstanding; T-102 = 6; T-103 = 40; T-104 = 3. The earlier returned T-104 unit is already included in its 3 and has no open loan.
- Issue quantity is a positive integer not exceeding on-hand; stock can never go negative. Low stock is flagged when `on_hand <= min_qty` after a transaction. It is a warning, not a block while enough stock exists.
- Each return line has quantity and disposition: `GOOD` restocks; `WORN_SCRAPPED` and `CONSUMED` close quantity without restocking. A loan closes when issued minus all accounted return lines reaches zero. Partial and mixed returns are normal. Returning "none" with known usage is recorded as `CONSUMED`; if usage is unknown, leave the balance open and explain it at shift end.
- Every issue creates its own loan even for the same operator and item. A return with no open loan, or above the remaining quantity, is rejected as a wrong scan.

### A-09 — Shift reconciliation and explanations
- No shift timetable was supplied, so there is no hard shift open/close or auto-lock. The reconciliation view is live at the business time and can be opened at any shift end.
- All open loans are listed with quantity, borrower, job, flags, holds and explanation state. A loan counts as explained when it has at least one explanation; the latest explanation is shown. Explanation is appended by keeper/supervisor with a non-empty reason, actor and time, applies to the whole remaining balance, and does not change custody, qty, status or calibration flags.
- Explanations persist while the loan is open and remain in history after return. "Every item back or explained" is satisfied when every open loan has an explanation; unexplained loans are listed explicitly. A returned item is always accepted after an explanation and closes the loan normally.

### A-10 — Undo / reversal rules
- Undo is available only to keeper/supervisor, only for a `GAUGE_ISSUE`, `GAUGE_RETURN`, `TOOL_ISSUE` or `TOOL_RETURN` event, and only with a non-empty reason (default "Wrong scan"). Each original event can be reversed once (`reverses_event_id` unique).
- **Tool issue reversal:** allowed only while that loan has no return or explanation; stock increases by the issued qty and the loan becomes `VOIDED`.
- **Tool return reversal:** allowed only for the latest non-reversed return line on the loan; for a `GOOD` line, current on-hand must be at least that qty (if those units were reissued, refuse). On-hand decreases for `GOOD`, the loan reopens by that qty if it was closed.
- **Gauge issue reversal:** allowed only while the loan is open, has no return or explanation, the gauge is still `ISSUED` on that loan, and has no active reservation; the gauge returns to `IN_TOOL_ROOM` and the loan is `VOIDED`.
- **Gauge return reversal:** allowed only if the gauge is currently `IN_TOOL_ROOM`, has no active reservation, no later calibration or other loan, and the return was `INTACT`; the gauge becomes `ISSUED` again and the loan reopens. A damaged/quarantined return cannot be undone this way.
- If any condition fails, the whole reversal is refused (HTTP 409) with the reason and nothing changes. Reservations use explicit cancel, not undo. Reversal history is never deleted.

### A-11 — Login, sessions and role boundaries
- Staff log in with username + the brief's 4-digit PIN. PINs are stored as salted `scrypt` hashes and checked with a constant-time comparison; unknown usernames still perform a dummy hash check and receive the same generic error as a wrong PIN. The demo PINs are documented for seeding only.
- A login creates a random 256-bit opaque token; only its SHA-256 hash is stored in `sessions`. The raw token is sent as cookie `toolroom_session` with `Path=/; HttpOnly; SameSite=Strict; Max-Age=43200` (`Secure` is off because the LAN app is plain HTTP). Idle timeout is a sliding 12 hours; expired sessions and sessions of inactive users are rejected and deleted. Each page load calls `GET /api/auth/me` to restore the session from the cookie. `POST /api/auth/logout` deletes the session row and sends `Max-Age=0`; logging out again is an idempotent success. Login success, login failure (without the PIN) and logout are appended to the audit trail.
- Roles are enforced on every protected API call from the database session, not from client headers/bodies and not merely hidden in the UI. The current increment has auth routes only; the same guard and permission map are used when operational routes are added.

| Action | Keeper | Supervisor | Quality |
|---|---|---|---|
| Issue/return gauges or tools, reserve/cancel, explain, undo | Yes | Yes | No |
| Send a gauge for calibration | Yes | Yes | Yes |
| Record calibration PASS/FAIL and new calibration date | No | No | Yes |
| View inventory, reservations, reconciliation, quality recall, audit verification | Yes | Yes | Yes |
| Override an expired-gauge block | No | No | No |

### A-12 — Persistence, startup and security boundary
- Default database is `data/toolroom.db` (override `TOOLROOM_DB`). On first start the server creates the directory, applies the schema and seeds once in a transaction; later starts never reseed. WAL, `synchronous=FULL`, foreign keys and a 5 s busy timeout are always set. Runtime DB, WAL/SHM and logs are not committed.
- The app is one Node process binding `0.0.0.0:3000` (override `PORT`). Windows Task Scheduler runs a startup script at boot with restart-on-failure; Docker is not used. No outbound network calls, CDN assets, analytics or telemetry.
- Append-only triggers and the hash chain make audit tampering evident inside the app. They do not protect against a host administrator who edits the database file and recomputes the chain; that boundary is documented, not overclaimed.

### A-13 — Seed provenance and storage conventions
- Instants are stored as UTC epoch milliseconds (`*_at_ms`); calendar dates such as calibration dates and exit dates are stored as `YYYY-MM-DD` IST text. Display and API formatting use IST.
- The brief does not name who issued the seeded loans, who created the seeded reservations, or who sent G-007 for calibration. Those rows carry `origin='SEED'` with no staff actor; their audit actor is `SYSTEM_SEED`. G-007's date-only send date (Nov 5) is stored at `2026-11-05T09:00:00+05:30`.
- The seed marker `app_meta.seed_version` is written in the same transaction as the seed rows. If data exists without the marker, the seeder refuses to run rather than duplicate rows.

## 2. Business rule register

| ID | Rule |
|---|---|
| BR-01 | All policy dates, timestamps, expiry, reservation windows and audit times come from the server business clock in IST; client clocks are ignored. |
| BR-02 | A gauge is valid through its `calibrated_until` date and expired from the next day. Due flags cover today through 7 days ahead. |
| BR-03 | Expired gauges, inactive operators, unavailable gauges and conflicting reservations cannot be issued; refusals change no state and are audited. No role can override expiry. |
| BR-04 | A gauge issue requires keeper/supervisor, active operator, `IN_TOOL_ROOM`, not expired, and no active reservation except a valid holder claim in-window. |
| BR-05 | A gauge issue creates one open loan (qty 1), sets `ISSUED`, fulfils any claimed reservation, uses its job when claimed, and returns calibration warnings. |
| BR-06 | Every gauge return is accepted against its open loan regardless of expiry or borrower status. `INTACT` → `IN_TOOL_ROOM`; `DAMAGED` → `QUARANTINED`; loan closes. |
| BR-07 | Sending for calibration requires no open loan and no active reservation, and sets `OUT_FOR_CALIBRATION` plus an open calibration record. |
| BR-08 | A calibration PASS needs quality, a new date on/after today and sets `IN_TOOL_ROOM`; FAIL sets/keeps `QUARANTINED` and exposes affected jobs. |
| BR-09 | A gauge that expires while out stays on its original loan and is flagged overdue-while-out; quality recall lists all recorded jobs for that gauge, or "unattributed" when no job was recorded. |
| BR-10 | Only active operators receive issues. Inactive operators may still be looked up for history; seeded issue after exit date is flagged, never rewritten. |
| BR-11 | Jobs are optional on issues and mandatory on reservations. Only existing jobs are accepted. |
| BR-12 | Reservation creation requires keeper/supervisor, active operator, valid job, eligible gauge, `from < to`, `from >= now`, window end not after calibration date, and at most one active reservation. |
| BR-13 | A reservation blocks all other issues from creation; only its holder can claim inside `[from,to)` and only if the gauge is issueable. It becomes `FULFILLED` on claim, `EXPIRED` at `to`, `CANCELLED` on cancel or quarantine. |
| BR-14 | Tool issue requires keeper/supervisor, active operator, optional job, positive integer qty and sufficient on-hand; on-hand decreases atomically. |
| BR-15 | Tool returns close quantity as `GOOD`, `WORN_SCRAPPED` or `CONSUMED`; only `GOOD` restocks; accounted quantity cannot exceed issued; zero open qty closes the loan. |
| BR-16 | Low stock is `on_hand <= min_qty`; it raises a warning and never blocks an otherwise valid issue. |
| BR-17 | Explanations are append-only annotations by keeper/supervisor with reason, actor and time; they do not close custody or alter stock, status or holds. |
| BR-18 | Reconciliation shows every open loan and marks it explained or unexplained; there is no automatic shift close or auto-return. |
| BR-19 | Every accepted action and consequential refusal appends to `audit_events` in the same transaction as the state change; `audit_events` cannot be updated or deleted via triggers or API. |
| BR-20 | Audit rows are hash-chained and verifiable; corrections are new reversal events limited to the latest safe action; original events remain forever. |
| BR-21 | PIN login and server-side RBAC follow the matrix in A-11; operators never log in. |
| BR-22 | Writes are serialised through `BEGIN IMMEDIATE`, guarded updates and partial unique indexes (`one open gauge loan`, `one active reservation`); repeated requests are idempotent. |
| BR-23 | Seed data is imported as-is on first start only. Anomalies, missing G-006 and historical gaps are preserved and surfaced, never silently corrected. |
| BR-24 | Scan input resolves exact normalised aliases; ambiguous or unknown input is refused with candidates where applicable, never guessed. |

## 3. Critical edge-case register

| ID | Case | Required behaviour |
|---|---|---|
| EC-01 | G-001 issued Nov 7 while valid, expires Nov 8 while out, has no job. | Remains open and `ISSUED`, flagged expired-while-out; Nov 7 issue is valid history. Recall shows job **unattributed**; return is accepted. |
| EC-02 | G-003 issued Nov 4 to Karthik, who left Oct 10; due Nov 10; no job. | On Nov 10 valid but DUE TODAY, with inactive-operator, post-exit and unattributed flags. Return accepted; new issue to Karthik refused. At Nov 11 00:00 it is expired-while-out. |
| EC-03 | G-002 is in the tool room and reserved for Meena/J-5503 on Nov 11 06:00–14:00. | No walk-in issue before or during the window; Meena can claim only inside the window. After 14:00 unclaimed, it is generally available. |
| EC-04 | G-004 is issued to Ravi/J-5502 but reserved for Meena/J-5502 on Nov 11 06:00–10:00. | Not auto-returned. If still out at 06:00 the claim fails; if returned intact during the window it is held for Meena; otherwise the reservation expires at 10:00. |
| EC-05 | G-007 is out for calibration since Nov 5. | Not in shift custody and not issueable/reservable. A PASS returns it to the tool room with a new date; a FAIL quarantines it and shows recall. |
| EC-06 | Two tabs try to issue the same in-room gauge simultaneously. | `BEGIN IMMEDIATE` plus the partial unique open-loan index lets exactly one commit; the other gets 409 showing current custody. |
| EC-07 | Scanner sends Enter twice while issuing a counted tool. | In-flight disable, 700 ms same-code suppression and the idempotency key prevent a second decrement; a retry with the same key returns the first result. |
| EC-08 | Two tabs issue the same counted tool concurrently. | Both may succeed only if stock covers both; each guarded decrement is atomic and stock never goes below zero. |
| EC-09 | Undo a gauge issue after it was returned, reserved or explained. | Refused; the return (if valid) must be reversed first in order, and explained loans are not reversible. No partial change. |
| EC-10 | Undo a GOOD tool return after that unit was reissued. | Refused because on-hand would go negative; history stays intact. A return not yet reused can be reversed, reopening the loan. |
| EC-11 | Return a damaged gauge that has an active reservation. | Return succeeds; gauge becomes `QUARANTINED`; reservation is auto-cancelled with a system audit entry. |
| EC-12 | Tool loan has 2 issued; return 1 worn and 1 good. | Two return lines; loan closes; only the good unit restocks. Issued 2, none returned can be `CONSUMED`, or left open and explained. |
| EC-13 | Issue T-101 when 10 are on hand; issue 7 leaves 3, at/below min 4. | Issue succeeds with low-stock warning. Issuing 11 is refused before any change. |
| EC-14 | Job omitted on a walk-in issue. | Issue succeeds (badge + item fast path); quality recall marks the loan unattributed. |
| EC-15 | Reservation passes `to` while the page is closed or after a power cut. | Lazy expiry on next check releases it; no timer or browser state is needed. |
| EC-16 | Operator name matches two people, or code matches an item and an alias for another entity. | No action; UI lists candidates or asks for canonical code. No guess is made. |
| EC-17 | Duplicate scans of `G-001`, `VC2231`, `g001`, `mm 0412`. | All resolve through normalised aliases to G-001 or G-002 as above; unknown or ambiguous strings change nothing. |
| EC-18 | Return scanned for a tool with no open loan, or more than outstanding. | Rejected as wrong scan; audit records the refusal. |
| EC-19 | Return a gauge after shift-end explanation or with an inactive borrower. | Accepted; loan closes, explanation history remains. |
| EC-20 | Restart after power cut or double seed run. | Database persists, uncommitted transaction rolls back, seed is not re-run, no IDs are renumbered. |
| EC-21 | Calibration PASS with a date before today, or result without an open calibration record. | Rejected; gauge status and calibration date stay unchanged. |
| EC-22 | A returned gauge's reservation window is still active. | Gauge is physically in the room but blocked to others; holder may claim inside the window. |
| EC-23 | Audit hash verification after any operation. | Recomputed chain matches from genesis; no API or trigger allows audit row mutation. |

## 4. Seed snapshot at 2026-11-10 09:00 IST

| Item | Projected state at seed | Notes / flags |
|---|---|---|
| G-001 | `ISSUED` to B-0102 (Meena), job null, cal 2026-11-08 | Open; expired-while-out; unattributed; unexplained. |
| G-002 | `IN_TOOL_ROOM`, reserved for B-0102, J-5503, Nov 11 06:00–14:00 | Blocked to others; not low/due. |
| G-003 | `ISSUED` to B-0103 (Karthik), job null, cal 2026-11-10 | Open; DUE TODAY; inactive operator, issued after exit; unattributed; unexplained. |
| G-004 | `ISSUED` to B-0101 (Ravi), J-5502, cal 2026-11-11 | Open; DUE IN 1 DAY; reserved for B-0102, J-5502, Nov 11 06:00–10:00. |
| G-005 | `IN_TOOL_ROOM`, cal 2026-12-20 | Available. |
| G-006 | — | Intentionally absent; gap preserved. |
| G-007 | `OUT_FOR_CALIBRATION` since 2026-11-05, cal 2026-12-05 | Open calibration record; not custody. |
| T-101 | 10 on hand, min 4, 2 outstanding to B-0101, J-5501 | Opening stock 12 less open 2; not low. |
| T-102 | 6 on hand, min 3 | Not low. |
| T-103 | 40 on hand, min 20 | Not low. |
| T-104 | 3 on hand, min 2, no open loan | Prior issued-and-returned unit is closed and absorbed; no timestamps exist, so no loan time is invented. |

Seed loans: G-001, G-003, G-004 and T-101 (4 open loans; 3 gauges and 2 drills outstanding; 0 explained). Seed reservations: G-002 and G-004, both `ACTIVE`. Users: Lakshmi/keeper/1111, Ramesh/supervisor/3333, Devraj/quality/4444 (documented demo PINs only and stored hashed). Operators: Ravi B-0101 active, Meena B-0102 active, Karthik B-0103 inactive from 2026-10-10. Jobs: J-5501 (M05, PN-20417), J-5502 (M09, PN-20533), J-5503 (M17, PN-20417).

## 5. Items for owner confirmation before coding

These are non-blocking because a default is chosen above, but they are the assumptions most worth overriding now:

1. A due-today gauge is issuable with a warning (A-02), rather than blocked.
2. Stock 12 for T-101 means 10 on hand after the two open issues (A-08).
3. A reservation holds a gauge from creation, not only inside its `[from, to)` window (A-07).
4. Job is optional on walk-in issues and required on reservations (A-04).
5. No lost-stock write-off in the slice; outstanding custody is explained, not auto-closed (A-09).
