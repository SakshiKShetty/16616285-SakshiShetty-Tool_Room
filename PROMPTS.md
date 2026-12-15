# Prompt Log

This file records the actual prompts sent to the AI in chronological order, verbatim. Tool invocations and command output are not prompts and are not logged. No prompt history is reconstructed or invented. Failed attempts, if any, will be added in the order they occurred.

## Turn 1 — 2026-12-15 (design phase)

Raw user prompt:

````text
We are starting the Q3 Tool Room Gauge & Cutting-Tool Manager assessment from scratch.

First, inspect the current project directory and read the complete candidate brief PDF.

Use the following technology:
- Node.js 22
- Built-in node:sqlite
- Vanilla HTML, CSS and JavaScript
- No unnecessary dependencies
- No cloud services or external API calls

IMPORTANT: Do not write application code yet.

Your first task is to:

1. Analyze all three pages of the candidate brief.
2. Identify stakeholder conflicts and resolve them according to the brief.
3. Identify all business rules and critical edge cases.
4. Create DESIGN.md (1–2 pages).
5. Create ASSUMPTIONS.md.
6. Create DECISIONS.md.
7. Create PROMPTS.md.
8. Create an initial README.md.
9. Propose the complete project folder structure.

Follow the assessment's documentation requirements.

Record actual prompts chronologically. Do not fabricate prompt history.

Do not install packages or generate application code yet.

When finished, show me:
- The project structure.
- DESIGN.md.
- ASSUMPTIONS.md.
- Important architectural decisions.

Wait for my approval before implementing anything.
````

## Turn 2 — 2026-12-15 (start implementation)

Raw user prompt:

````text
Start implementing the project now.

First, inspect the existing project files and create the basic Node.js server using the architecture in DESIGN.md.

Set up the SQLite database connection and schema.

Do not implement the UI or business features yet.

Make sure the server starts successfully. Tell me the exact command to run it and show me the result.

Update PROMPTS.md with this prompt.
````

## Turn 3 — 2026-12-15 (database schema, initialization and seed)

Raw user prompt:

````text
Implement the initial SQLite database schema and database initialization.

Use the tables and rules described in DESIGN.md and ASSUMPTIONS.md.

Seed all the sample users, operators, jobs, gauges, cutting tools, existing loans and reservations exactly as specified in the candidate brief.

Ensure the database is created only once and is not reseeded on every server restart.

Do not implement UI or other business features yet.

Run the initialization and verify that the seed data is correct. Update PROMPTS.md with this prompt.
````

## Log notes

- Turn 1 was paused after `DESIGN.md`, `ASSUMPTIONS.md` and `DECISIONS.md` were written and before `README.md` and this file were created. Both were completed at the start of Turn 2. This note describes file state only; it is not a prompt.
- Turn 2 was interrupted by Turn 3 before the server, schema or seed files were finished; the docs-first commit (`e83c731`) was already made before application code.
- The runtime foundation requested across Turns 2 and 3 (Node server, SQLite schema v1, one-time seed, verification and tests) was completed together and committed after Turn 3. No further user prompt occurred during that work.
- No failed prompt submissions occurred. No earlier prompts exist in this session.
