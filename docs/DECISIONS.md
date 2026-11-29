# AidFlow decisions

Decisions recorded from Phase 0, Phase 0.5, and the supplied engineering rules.
Dates use the project owner's local date.

- **2026-11-29 — Audit phases are read-only until their scope authorizes changes.**
  The initial audit and Phase 0.5 were review-only; no application code was changed.
- **2026-11-29 — Work on `integration` or a feature branch from it; never `main`.**
  Preserve the protected mainline and keep changes reviewable.
- **2026-11-29 — Root `AidFlow` is canonical; `AidFlow_FINAL` is reference only.**
  Root is the integration checkout and contains the Python service; FINAL has no Git history.
- **2026-11-29 — Do not copy FINAL files before reporting their differences.**
  FINAL contains distinct traffic, pre-alert, and driver-response work that needs review.
- **2026-11-29 — PostgreSQL is the only live source of truth for cases, ambulances, and hospitals.**
  Avoid divergent live records across services.
- **2026-11-29 — Python is stateless and receives candidate hospitals from the backend.**
  The live recommendation must use PostgreSQL records rather than Python's demo dataset.
- **2026-11-29 — Use one ranking policy in Python and mirror it in the TypeScript fallback.**
  Shared golden cases will enforce parity across both implementations.
- **2026-11-29 — The backend will call Python `/recommend-hospital` with timeout and TypeScript fallback in Phase 3.**
  Keep Python as the primary ranking engine while preserving availability if it is down.
- **2026-11-29 — Do not build a separate triage service for port 8100.**
  Remove or disable the unused `TRIAGE_SERVICE_URL` integration behind a flag instead.
- **2026-11-29 — Keep open control-room access for the demo, gated by an environment flag in Phase 5.**
  Retain the classroom workflow while making the shortcut explicitly controllable.
- **2026-11-29 — Unknown or stale hospital capacity must be shown as unknown/stale, never fresh.**
  Capacity freshness affects emergency recommendations and must not be implied.
- **2026-11-29 — Never recommend a hospital known to have zero ICU beds when ICU is required.**
  This is an emergency safety constraint.
- **2026-11-29 — Preserve existing graph, Haversine, OSRM, and ORS providers; add Python as a provider.**
  Keep existing routing behavior available while integrating Python.
- **2026-11-29 — Routing fallback order is Python → graph → Haversine, with `source` and `isFallback` on every result.**
  Show the UI which engine produced a route and whether it is a fallback.
- **2026-11-29 — Cross-service calls need timeouts, fallbacks, and request-ID logging.**
  Bound failures and make them traceable.
- **2026-11-29 — Keep external JSON camelCase and Python JSON snake_case; convert in adapters only.**
  Contain casing conversion at service boundaries.
- **2026-11-29 — Use `{ error: { code, message, details } }` for errors across services.**
  Keep client error handling consistent.
- **2026-11-29 — Database migrations are append-only.**
  Avoid breaking databases where an earlier migration may already have been applied.
- **2026-11-29 — Run destructive database commands only against `aidflow_test` or with explicit approval.**
  Protect user data and any non-test database.
- **2026-11-29 — Label demo data in API responses and the UI.**
  Prevent simulated information from appearing live or operational.
- **2026-11-29 — Demo shortcuts such as open access and autopilot must default off in production.**
  Prevent demo behavior from silently carrying into production mode.
- **2026-11-29 — Do not commit secrets; document each environment variable and pin Python dependencies.**
  Make setup reproducible without embedding credentials.
- **2026-11-29 — Stop after each phase and wait for approval before starting the next.**
  Keep work bounded and reviewable.
- **2026-11-29 — Do not commit or discard the existing dirty-tree work before the owner's safety snapshot.**
  Preserve the in-progress changes for the owner to back up and review.
- **2026-11-29 — Port FINAL migrations as new files with the next free numbers, written idempotently (`IF NOT EXISTS`/guarded backfills).**
  Preserve root migration history and avoid breaking databases that applied FINAL's versions.
- **2026-11-29 — Port FINAL features one at a time using `docs/MERGE_PLAN.md`, each on its own feature branch with tests green.**
  Review changes independently and preserve root's driver and telemetry work.
- **2026-11-29 — Move the repository from OneDrive to `C:\dev\AidFlow`.**
  OneDrive synchronization risks corrupting Git metadata, dependencies, the Python environment, and the large graph file.
