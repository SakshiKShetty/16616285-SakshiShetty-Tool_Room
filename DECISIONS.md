# Decisions

**Status:** runtime foundation and staff authentication implemented and verified, 2026-12-15. Design docs were committed first (`e83c731`); the server/schema/seed foundation is in `9ab272f`; staff login/logout, sessions, RBAC guards and the minimal sign-in UI are in the next commit. Operational business features are still pending. This file is updated as implementation proceeds.

## What works / What partly works / What I did not do

### What works
- **Design deliverables are complete:** all three brief pages were reviewed; stakeholder conflicts, business rules (BR-01–BR-24) and edge cases (EC-01–EC-23) are in [DESIGN.md](DESIGN.md) and [ASSUMPTIONS.md](ASSUMPTIONS.md). They were committed before any application code.
- **Node server runs:** `node src/server.js` listens on `0.0.0.0:3000`, serves the minimal staff sign-in page, static assets and JSON `/api/*` routes, and shuts down cleanly. Startup fails clearly on invalid config before binding a port.
- **SQLite foundation works:** schema v1 applies once via `PRAGMA user_version`; WAL, `synchronous=FULL`, foreign keys and a 5 s busy timeout are set; `STRICT` tables, partial unique indexes (one open gauge loan, one active reservation), immutable loan identity, non-negative stock, append-only audit/explanation triggers and tool over-return guards are in place.
- **Seed works once:** all brief sample users, operators, jobs, gauges, tools, 4 open loans, 2 active reservations, the G-007 calibration record and 8 chronological hash-chained `SYSTEM_SEED` audit events are created transactionally. The `app_meta.seed_version` marker prevents reseeding on restart; pin hashes and the audit chain verify. Demo staff PINs verify against their hashes.
- **Staff login/logout works:** Lakshmi (`1111`, keeper), Ramesh (`3333`, supervisor) and Devraj (`4444`, quality) authenticate through `POST /api/auth/login` against their stored salted scrypt hashes. A random 256-bit opaque token is set in an HttpOnly, SameSite=Strict, `Path=/` cookie; only its SHA-256 hash is stored in `sessions`. `GET /api/auth/me` restores the session after a page refresh and across restarts within the 12-hour sliding idle window. `POST /api/auth/logout` deletes the session and clears the cookie; old cookies then get `401`.
- **Server-side roles are enforced:** `src/auth/rbac.js` holds the keeper/supervisor/quality permission matrix and the router resolves the role from the database session, ignoring client role headers. Tests mount permission-protected routes and prove: keeper/supervisor pass `window.operate`, quality gets `403`; only quality passes `calibration.record`; all three pass `calibration.send`; nobody passes `override.expiry`; unauthenticated and logged-out requests get `401`.
- **Minimal sign-in UI works:** `GET /` serves vanilla HTML/CSS/ES modules with username + PIN form, signed-in role/access summary and a Log out button. No external assets; CSP, `nosniff` and frame-deny headers are set.
- **Verification passes:** `node scripts/init-db.js` prints `Verification: PASS` even after login/logout audit events exist (`seedAuditEvents=8`, total `auditEvents` grows). `node --test` passes **15/15** tests, including all three accounts, wrong-PIN rejection, malformed requests, session expiry, restart persistence, logout revocation, role restrictions and UI assets.

### What partly works
- **Only the runtime foundation and authentication exist.** Expiry gates, scan resolution, issue/return, reservations, calibration results, recall, explanations, reversal and reconciliation are specified but not implemented in the service/UI.
- **No production business route uses the role guard yet.** The RBAC map and router guard are wired and verified with injected test routes; the next feature commit should attach them to real routes (for example, quality-only calibration result, keeper/supervisor issue/return).
- **No login throttling.** PIN verification uses timing-safe hash checks and generic errors (with a dummy hash for unknown users), but repeated wrong PIN attempts are only audited, not rate-limited. Four-digit PINs are acceptable only for this LAN kiosk; revisit if exposed beyond the LAN.
- **Seed quantities and missing actor/time details rely on interpretation.** T-101's stock of 12 is treated as opening stock (10 on hand after 2 open issues); T-104's returned unit is included in 3 on hand with no dated loan fabricated; G-007's Nov 5 send is stored at 09:00 IST; seeded loans/reservations have `origin=SEED` and no staff actor because the brief names none. These are flagged in ASSUMPTIONS §4–§5 for confirmation.
- **The seed marker is simple:** it protects normal restarts and rolls back with the seed transaction, but is not a substitute for backup/restore (it lives in the same database).
- **Node prints an `ExperimentalWarning`** for built-in `node:sqlite` on Node 22; functionality works but the API is marked experimental upstream.
- **Auto-start is still defined conceptually only.** The Windows Task Scheduler scripts are not built or verified.

### What I did not do
- No operational business endpoints or UI beyond staff sign-in/sign-out: no operator scan flow, issue/return, reservation, calibration, reconciliation, audit viewer or business undo.
- No Windows boot/startup script, no explicit `reset-demo` script, no Dockerfile or Compose file (Docker is not used), no cloud/external calls, no npm packages installed.
- No final typed design write-up was generated. The brief requires that document to be written by the candidate in their own words and checked for AI authorship, so I must not write it.

## ADR records

### ADR-01 — Zero-dependency Node 22 modular monolith
- **Decision:** One Node.js 22 process uses `node:http` to serve the JSON API and static files, and `node:sqlite` (`DatabaseSync`) for the single local database. Frontend is vanilla HTML/CSS/ES modules. Tests use built-in `node:test`; hashing uses built-in `node:crypto`. No runtime packages and no Docker.
- **Alternatives:** Express/Fastify + `better-sqlite3`; React/Vite SPA with a separate backend; Docker Compose for runtime and auto-restart.
- **Why:** Matches the requested stack and the one-PC, LAN-only setting. Fewer moving parts means no install step, no supply-chain surface and full control over transaction and audit semantics. Synchronous SQLite calls suit sub-millisecond crib writes. Node 22.20.0 on this machine loads `node:sqlite` without a flag (an experimental warning is printed); Node ≥ 22.13 is required.
- **Revisit if:** The target PC cannot run Node ≥ 22.13, write concurrency grows beyond one process, or the brief's stack constraint changes.

### ADR-02 — Server-authoritative writes with database guards and idempotency
- **Decision:** Every command runs `BEGIN IMMEDIATE`, re-reads state, applies guarded writes and appends audit in the same transaction. Partial unique indexes enforce one open gauge loan and one active reservation per gauge. Tool stock uses a conditional `UPDATE ... WHERE on_hand >= ?`. The client disables the scan box in flight, suppresses the same code for 700 ms and sends an idempotency key; the server stores and replays the result for a reused key.
- **Alternatives:** An in-memory JavaScript mutex or queue; optimistic version checks only; trusting the UI to prevent double scans.
- **Why:** Two tabs, a double-triggering scanner, a network retry or a power cut cannot be made safe in the browser alone. Database constraints and guarded updates remain authoritative even if a client is buggy.
- **Revisit if:** Multiple Node processes or write-heavy multi-crib use is introduced; then a shared lock/queue strategy and broader concurrency testing are needed.

### ADR-03 — A due-today gauge is valid; expired gauges are blocked with no override
- **Decision:** `calibrated_until` is inclusive through end of day in IST. Expired (`calibrated_until < today`) is refused for issue and reservation and can never be overridden. Due today and due within 7 days are flagged; due-today may still be issued. Expiry while out leaves the original loan intact and raises an overdue/recall flag.
- **Alternatives:** Treat a gauge as expired from 00:00 on its due date (stricter); let the keeper or quality override expiry with a note; use calibration timestamps instead of dates.
- **Why:** The sample explicitly calls G-001 "EXPIRED" and G-003 "DUE TODAY", which reads as valid-through-date semantics. It enforces Devraj's hard rule without stopping Lakshmi issuing a gauge that is still in calibration. The due warning keeps quality visible, and mid-loan expiry is handled by recall rather than rewriting history.
- **Revisit if:** Quality's SOP says the due date itself is already non-conforming. That is a one-predicate change plus boundary tests (G-003 would become blocked on 2026-11-10).

### ADR-04 — Inject a business clock anchored to the sample date
- **Decision:** A single server `Clock` supplies "now"; the demo defaults to `2026-11-10T09:00:00+05:30`; `TOOLROOM_NOW=live` uses real time, and an ISO value pins another time. Business timezone is fixed IST (UTC+05:30).
- **Alternatives:** Use real wall-clock time (all sample gauges would be expired and reservations past); trust the browser's date; use a date-only clock with no time of day.
- **Why:** The sample's labels, due flags, G-004's reservation window and tests only make sense relative to the brief's "today". An injectable clock also makes expiry and reservation-expiry tests deterministic after a restart.
- **Revisit if:** Deploying for real operation: default should become live, ideally with the date/time shown in the header.

### ADR-05 — Append-only hash-chained audit and compensating reversals
- **Decision:** `audit_events` is append-only, protected by `BEFORE UPDATE`/`BEFORE DELETE` triggers, with a SHA-256 chain over canonical row data. No API edits or deletes events. Undo creates a reversal event referencing the original (unique), only when it is the latest safe action and the resulting state/stock is valid. Consequential refusals are also recorded.
- **Alternatives:** Soft-delete flags or an `edited_at` column; editable history with an audit side table; triggers without a hash chain.
- **Why:** Devraj requires tamper-proof records and Lakshmi needs wrong-scan correction. A compensating event satisfies both: the visible history explains what happened and the original scan is never erased. Restricting reversal to the latest safe action prevents impossible states such as negative stock.
- **Revisit if:** External WORM storage or cryptographic anchoring off the host is required. A host administrator can still rewrite the database and chain; the in-app guarantee should not be overstated.

### ADR-06 — Reservations are hard holds with lazy expiry
- **Decision:** A reservation blocks all other issues from creation through its window. Only the named active operator can claim it inside `[from, to)` on the reserved job. It is fulfilled by the claim, expires at `to`, and is cancelled explicitly or automatically if the gauge becomes quarantined. Expiry is evaluated lazily before reads/writes and by a sweep, never only by a timer.
- **Alternatives:** Advisory reservation that only warns walk-ins; hold only inside the window; first-come queue or automatic release at window start.
- **Why:** Ramesh's concern is that a gauge will be "gone" tomorrow. An advisory hold or a hold that starts tomorrow cannot prevent an overnight issue, so it would not solve his problem. Lazy expiry survives power cuts and page closures. Reserving an issued G-004 is allowed without pretending it has been returned.
- **Revisit if:** Hard holds cause unacceptable idle stock; a future version could allow scoped issue before the window with an enforced due-back time.

### ADR-07 — Explain open custody; never auto-close or auto-return it
- **Decision:** Returns are always accepted. New issues require an active operator. An open loan is never closed automatically at shift end; keeper/supervisor can append an explanation (reason, actor, time). The loan stays open and flagged; once truly returned it closes normally. Lost-stock write-off is not in the slice.
- **Alternatives:** Auto-close all open loans at shift end; let the keeper clear a loan with a single "lost" button; hide inactive-operator loans.
- **Why:** Auto-closing destroys the custody truth and auditability. Explanations let Ramesh run a "back or explained" shift-end check without pretending Karthik's gauge came back. Seeded anomalies stay visible until physically resolved or formally written off later.
- **Revisit if:** Unit-2 needs a formal lost/damaged write-off or disposal workflow; that should be a separate supervisor/quality action with its own approval and history.

### ADR-08 — Optional job on issue, required job on reservation
- **Decision:** Fast-path issues need only an active operator and item; job is an optional inline field. Reservations require an existing job. Every quality view marks job-less loans as unattributed.
- **Alternatives:** Require a job for every issue (slower line, conflicts with "scan badge, scan item, done"); ignore jobs entirely (no recall).
- **Why:** The seed itself contains G-001 and G-003 with no job, showing the real workflow permits it. Refusing to guess a job is more honest than auto-attributing one, and quality can see exactly which loans lack traceability.
- **Revisit if:** Quality makes job mandatory before issue, or the system is integrated with a job/MES source.

### ADR-09 — Seed stock is opening stock; low stock is `on_hand <= min`
- **Decision:** T-101 starts at 10 on hand (12 baseline minus 2 open issued), T-102 6, T-103 40, T-104 3. Low stock is flagged at or below minimum and never blocks an otherwise valid issue. Stock cannot go negative.
- **Alternatives:** Treat 12 as on-hand and have 14 total (risk of overstating availability); flag low stock only below minimum; block issues at minimum.
- **Why:** The sample describes 2 as currently issued and T-104 as already returned. Treating the listed stock as baseline and deducting open issues is the conservative reading. Flagging at `<= min` matches a reorder point; blocking at minimum would stop the crib from serving the line even when stock physically exists.
- **Revisit if:** The brief owner confirms `Stock: 12` is current shelf quantity. Only seed and tests for T-101 would change.

### ADR-10 — Preserve seed anomalies and do not invent missing history
- **Decision:** Seed G-003's post-exit issue, G-001/G-003 job-less loans, G-001's expiry-while-out, G-004's future reservation and the missing G-006 exactly as given. T-104's prior loan has no timestamps, so no dated loan row is fabricated; its return is absorbed into opening stock. Seed runs once on an empty database only.
- **Alternatives:** Clean/normalise the seed (drop the Karthik loan, invent jobs, renumber G-006, assign made-up T-104 dates).
- **Why:** The sample is a realistic starting state full of exceptions; hiding them would remove the main quality and reconciliation scenarios. Invented timestamps would undermine the audit record.
- **Revisit if:** Never for the assessment sample; a production import should instead validate and reject or quarantine bad rows explicitly.

### ADR-11 — Keyboard-first single-page UI with one scan box
- **Decision:** A vanilla JS single-page app shell with a persistent focused scan box, explicit Issue/Return modes, inline fallbacks, and dedicated views for inventory, reservations, quality recall, reconciliation, audit and demo/operator context. No framework, bundler, icon CDN or web font.
- **Alternatives:** Multi-page server-rendered forms; a modal wizard per transaction; a React/Vite app.
- **Why:** Lakshmi's workflow is badge, item, done; keeping the scan box focused with immediate feedback is the shortest path. Vanilla modules keep the dependency and build story simple for a LAN kiosk. Separate views still give supervisor and quality what they need on their PCs.
- **Revisit if:** The UI grows well beyond the slice or needs offline/PWA features; even then, keep the server-authoritative API.

### ADR-12 — Boot auto-start via OS task, not Docker
- **Decision:** Run directly on Windows with Node ≥ 22.13 and a Task Scheduler "At startup" task calling a PowerShell start script, configured to restart on failure. No Dockerfile or Compose file. SQLite WAL with `synchronous=FULL` carries crash recovery.
- **Alternatives:** Docker Compose with `restart: unless-stopped`; NSSM/Windows service wrapper; PM2 (extra npm dependency).
- **Why:** Docker is optional and would add a runtime dependency to the single-PC setup. The OS task starts the process after power restoration and the database handles atomic recovery; Node is the only requirement.
- **Revisit if:** The plant standardises on Docker or a Linux host; the same process and SQLite file work there with an equivalent service unit.

### ADR-13 — Staff PIN sessions, shared window powers for supervisor, quality owns results
- **Decision:** Staff log in with username + hashed 4-digit PIN and a server-side session cookie. Keeper and supervisor have identical window powers (issue, return, reserve, cancel, explain, undo, send for calibration); quality records calibration PASS/FAIL and reads compliance views; quality can also send for calibration. Operators never log in. No role can override expiry. PINs are seeded from the brief for the demo.
- **Alternatives:** One shared kiosk login; Windows OS accounts only; operator logins; keeper-only window actions with supervisor read-only.
- **Why:** Audit needs a named actor, and Ramesh must genuinely be able to run the window when Lakshmi is on leave. Separating calibration results from the person issuing gauges gives quality its own control without adding a second approval workflow.
- **Revisit if:** Badge-based staff login is available or plant security requires SSO/smart cards. Four-digit PINs are acceptable only because this is a LAN-internal kiosk.

### ADR-14 — Epoch-millisecond instants, IST date strings and explicit seed provenance
- **Decision:** Store every instant as an `INTEGER` Unix epoch-millisecond column (`*_at_ms`, UTC) and every calendar date as `TEXT` `YYYY-MM-DD` in IST with a `GLOB` shape check. Seeded historical loans, reservations and the G-007 calibration row carry `origin='SEED'` with a null staff actor; their audit actor is `SYSTEM_SEED`. The date-only G-007 send is stored at `2026-11-05T09:00:00+05:30`. Add an `app_meta` table for `seed_version` and seed metadata, applied with schema v1.
- **Alternatives:** Store ISO-8601 text with mixed offsets (lexical comparisons unsafe, parsing depends on normalization); fabricate staff issuers/creators and a full timestamp for every seed row; detect "already seeded" only by row counts.
- **Why:** Integer comparisons are unambiguous across offsets and host timezones; date strings match how calibration dates and exit dates are defined in the brief. `origin=SEED` keeps unknown historical actors honest instead of attributing them to Lakshmi or Ramesh. `app_meta` makes reseed prevention explicit and atomic with the seed.
- **Revisit if:** A later reporting layer prefers ISO strings (serialize at the API boundary); real imports need richer provenance than the single `SEED` origin.

### ADR-15 — Opaque server-side staff sessions, HttpOnly cookie and permission-based route guards
- **Decision:** Staff log in with username + PIN checked by `scrypt` + `timingSafeEqual` against `users.pin_hash`; unknown usernames still run a dummy hash check and all failures return the same `401`. A successful login creates a random 256-bit token, stores only its SHA-256 hash in `sessions`, and sets `toolroom_session` with `Path=/; HttpOnly; SameSite=Strict; Max-Age=43200` (no `Secure` because the LAN app is HTTP). `GET /api/auth/me` restores/refreshes the session; logout deletes the row and clears the cookie. Routes are protected by default; a central `isAuthorized` check maps the DB role to permissions (`window.operate`, `calibration.send`, `calibration.record`, `view.operations`, `override.expiry`). Login success/failure and logout are audited without PINs. A minimal local sign-in page consumes the three auth endpoints.
- **Alternatives:** Stateless JWT or signed cookies (can't revoke server-side without a blocklist; role changes stay stale until expiry); session tokens in `localStorage` (readable by XSS); HTTP Basic auth (no logout, browser-handled credentials); client-side role checks only (not enforcement); a shared kiosk login (no accountable actor).
- **Why:** Server-side opaque sessions give real logout, survive refreshes and restarts, and keep credentials out of JavaScript. Resolving the role from the database session on every protected request means forged `X-Role` headers or request bodies cannot elevate privileges. Permission names follow ASSUMPTIONS A-11 so later routes can attach the right guard without rewriting auth.
- **Revisit if:** The app moves behind HTTPS (add `Secure`), an SSO/smart-card staff login becomes available, or lockout/rate-limiting policy is required. Login throttling is deliberately not added in this increment.

## Where the AI was wrong and how I caught it

No application code has been generated yet, so there are no AI implementation bugs to report. The log will grow during implementation.

| When | What the AI got wrong | How it was caught | Resolution |
|---|---|---|---|
| 2026-12-15, design drafting | An early DESIGN sentence said expired gauges "cannot be issued, reserved or calibrated out", which would prevent sending an expired in-room gauge for calibration. | Caught while cross-checking DESIGN against ASSUMPTIONS A-03 (sending for calibration is allowed from `IN_TOOL_ROOM`, even if expired). | Corrected before finalising: expired gauges cannot be issued or reserved, but can be sent for calibration; A-03/BR-07 remain the source of truth. |
| 2026-12-15, design drafting | A rewrite of DESIGN briefly contained a misspelled ASSUMPTIONS link (`ASSUMPTIONS.md`) and ASSUMPTIONS contained the typo "unpaid custody" for outstanding custody. | Caught immediately by grepping the Markdown for the link and the phrase before committing. | Both corrected before the docs-first commit. |
| 2026-12-15, seed implementation | The first seed draft appended loan audit events in list order (G-001, G-003, G-004, T-101) and the G-007 calibration event last, so audit event IDs were not chronological even though timestamps were historical. | Caught by reading the seed's audit sequence against the timestamps before running initialization; added an assertion/test that `occurred_at_ms` is non-decreasing by event ID. | Reordered appends to G-003 (Nov 4), G-007 calibration (Nov 5), G-001 (Nov 7), G-004 (Nov 10 06:30), T-101 (07:00), reservations and completion (09:00). |
| 2026-12-15, first test run | Three tests failed on test-code mistakes, not application defects: a helper migrated before asserting `migration.applied === true`, an "immutable" test updated `operator_badge` to the value it already had, and strict deep-equal compared plain objects with `node:sqlite` null-prototype rows. | Caught by running `node --test` and inspecting each failure line; fixed the test setup/expected values and converted rows to plain objects. | Re-ran `node --test`: 10/10 pass; no application code needed changing for those three failures. |
| 2026-12-15, after adding staff auth | The verification helper counted all `audit_events` as an expected seed count of 8. That was true only immediately after seeding; once login/logout events were appended, `node scripts/init-db.js` would report a false seed mismatch even though the seed was correct. | Caught by running `init-db.js` after a live login/logout smoke test: seed rows matched, but total audit events had grown. | Split `seedAuditEvents` (fixed at 8, filtered by `SYSTEM_SEED`) from total `auditEvents`; verification now checks the seed count and reports the total separately, and the hash chain is verified over every event. |
| 2026-12-15, auth regression run | The existing server test still expected the old `405` message (`Use GET /api/health.`) after the router was generalised to `Use GET for this endpoint.` | Caught by the `node --test` regression run; updated the test expectation, not app behaviour. | Re-ran full suite: 15/15 pass. |
| 2026-12-15, brief review | Tooling limitation, not a business claim: the built-in PDF reader could not pass the PDF to the model. | Read error was explicit; extracted the full three-page text with the already-installed `pypdf` library in read-only mode and checked page count and all sections. | All three pages were reviewed; no package was installed and no application dependency was added. |
