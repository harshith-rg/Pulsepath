# AidFlow progress

Last updated: 2026-11-29

## Current phase

- **Phase 0.5: complete.** Audit follow-up, folder comparison, dirty-tree review,
  and static Python routing/recommendation review are complete.
- **Phase 1: next, not started.** Waiting for the user's explicit “continue”.

## Source of truth

- `C:\Users\harsh\OneDrive\Desktop\AidFlow` on `integration` is canonical.
- `C:\Users\harsh\OneDrive\Desktop\AidFlow_FINAL` is reference material only.
  Its differences were reported; no files have been copied from it.
- The repository will move to `C:\dev\AidFlow`. OneDrive sync risks corrupting
  `.git`, `node_modules`, `.venv`, and the graph file.

## Current state

- The working tree contains existing uncommitted backend, frontend, and test changes.
  They have not been committed or discarded.
- The user plans to create a safety snapshot before any commit.
- PostgreSQL socket access and the Python launcher need local environment repair.
  No database reset, migration, install, test, or server command has been run as part
  of Phase 0.5.
- Phase 0 and 0.5 were read-only audits; no application code was changed.

## Known issues

- Python snapping omits origin/destination connector distance and polyline endpoints.
- Python routing and recommendation apply no snap-distance limit; distant snaps should
  return `OUT_OF_COVERAGE`.
- Python `/route` request validation coerces strings and booleans to numbers.
- Python demo hospital data is stale by default; the stale-capacity rule can let
  hospitals with zero ICU beds through for ICU cases.
- The Python routing provider falls straight back to Haversine when Python is down.
- Root and FINAL use migration numbers 005 and 006 for different changes.
- The 72 MB road graph is gitignored and must be supplied by the setup script.
- Frontend bundles include the 4.4 MB hospital directory JSON.
- `TRIAGE_SERVICE_URL` points to a service that is not present in either folder.
- Hospital directory imports assign unknown-capacity records a fresh timestamp.

## Roadmap

- **Phase 1:** Make everything run locally. One-command setup per service, `.env.example`, DB setup/seed with realistic Bengaluru hospital data, README "How to run".
- **Phase 2:** Fix blockers and contract mismatches between the two folders.
- **Phase 3:** Integrate the Python routing/ranking service as the "python" provider (with timeout + fallback to the existing providers if it is down).
- **Phase 4:** Complete the end-to-end flow across frontend, backend, and real-time updates.
- **Phase 5:** Hardening: input validation, error handling, auth/role checks, logging.
- **Phase 6:** Tests: unit tests for routing/ranking, API tests for key endpoints, one end-to-end happy-path test.
- **Phase 7:** Polish and demo readiness: UI states (loading/error/empty), seed demo scenario, final README with architecture diagram description and API list.

## Phase 1 scope

After approval, make local setup reproducible: verify the services and environment
examples, establish safe database setup/seed instructions, and document how to run
the application. Do not commit until the user confirms the safety snapshot is ready.
