# AGENTS.md — AidFlow engineering rules (read before any work)

## Project
AidFlow: AI-Based Smart Ambulance Hospital Recommendation System (Bengaluru).
Flow: report emergency → control room sees it live → ambulance dispatched →
route + ETA → hospitals filtered & ranked → recommendation on map → live tracking.
Services: React/TS/Vite frontend (5173 control, 5174 user), Express/TS backend +
Socket.IO (4000), PostgreSQL, Python FastAPI routing/ranking service (8000).

## Working rules
- Branch: work only on `integration` or feature branches from it. Never touch `main`.
- Read before writing. Never invent files, routes, env vars, columns or fields.
- Small, reversible changes. One concern per commit. Conventional commit messages.
- After every change: run typecheck, build and the relevant tests; show real output.
- Never run destructive DB commands (db:reset, DROP) except on `aidflow_test` or when
  explicitly approved.
- Stop at the end of each phase and wait for approval.
- Explain every change simply: WHAT, WHY, HOW TO TEST (the owner is a student).

## Architecture decisions (do not change without approval)
- PostgreSQL is the ONLY source of truth for hospitals, ambulances and cases.
- Python service is stateless: the backend sends candidate hospitals; Python routes
  and ranks them. Python must not keep its own hospital dataset in the live flow.
- One ranking policy, documented in docs/RANKING_POLICY.md, implemented in Python,
  mirrored by the TypeScript fallback. Parity is enforced by shared golden test cases
  in shared/golden/ranking_cases.json run by BOTH test suites.
- Routing fallback chain: python → graph → haversine. Every result carries `source`
  and `isFallback` so the UI can show it honestly.
- Every cross-service call has a timeout, a fallback, and a log line with a request id.

## Database
- Migrations are append-only. Never edit or renumber a migration that may have been
  applied anywhere; add a new one instead. Each migration must apply cleanly to an
  empty DB and be idempotent where possible.
- Porting migrations from another snapshot = new file, next free number, idempotent SQL.

## API contracts
- External JSON is camelCase (backend/frontend); Python is snake_case. Convert ONLY in
  the adapter layer (backend/src/modules/routing/providers/python.ts and a matching
  recommendation adapter).
- One error format everywhere: { error: { code, message, details } }.
- Any contract change updates: types (frontend + backend), Python schemas, tests, docs.

## Safety (this is an emergency app)
- Never recommend a hospital that has known zero ICU beds for a case that requires
  ICU. Unknown or stale capacity must be shown as "unknown/stale", never as fresh.
- Demo/simulated data must be labeled as demo in API responses and the UI.
- Demo-only shortcuts (open control room, autopilot) must sit behind env flags that
  default to OFF in production mode.

## Config & secrets
- Never commit secrets. Every env var must exist in the matching .env.example with a
  comment. Pin Python dependency versions.

## Docs to keep updated (memory across sessions)
- docs/PROGRESS.md — what's done, what's next, current phase.
- docs/DECISIONS.md — dated decision log (why we chose X).
- docs/ARCHITECTURE.md, docs/API.md, docs/SETUP.md.
Update these at the end of every phase.
