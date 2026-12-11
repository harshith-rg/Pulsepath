# AidFlow concurrent driver response flow

- A dispatch round creates up to six parallel requests, with a shared server timestamp and 20-second expiry.
- The nearest ranked ambulance is initially stored as `emergencies.dispatch_assignee_id`. A dispatcher can select another active pending request from the Control Room.
- Only the authenticated driver assigned to the currently designated ambulance can accept.
- Acceptance is serialized by locking the emergency row; the winning request stores `accepted_at`, the ambulance is assigned, and all other pending requests are cancelled in the same transaction.
- Unanswered requests become `expired` through the one-second scheduler sweep. When the batch is fully expired, the backend emits `emergency:resolved` with `outcome: expired` and creates a dispatcher alert. No simulated auto-accept or silent auto-retry is performed.
- `/driver-responses` and `/emergencies/:id/requests` restore persisted history and expiry timestamps after refresh. Socket.IO broadcasts `emergency:new`, `request:update`, and `emergency:resolved`; the frontends also poll as a recovery path.

## Database migration

Run `cd backend && npm run db:migrate` to apply `007_driver_response_flow.sql`. This adds the designated ambulance reference and per-request distance, ETA, sent, and accepted timestamps. Do not reset an existing database unless you intend to discard demo data.

## Demo test

Use `driverN@aidflow.demo` with the password configured by `SEED_DEMO_PASSWORD` (default `ChangeMe123!`). Report an emergency from the User frontend at port 5174, choose the designated pending ambulance from Control Room at port 5173, then sign in as that driver on `/driver-response` and accept within 20 seconds. The other requests must be cancelled. For the timeout case, wait 20 seconds; requests expire and the dispatcher can retry.

## Follow-up update — no-login multi-accept flow (2026-12-10)

- Driver Response no longer renders a driver sign-in form or requires a driver session to accept an offer.
- The five nearest available ambulances receive requests. Any listed offer can be accepted; the first valid acceptance assigns that ambulance and terminates every other pending request.
- The acceptance endpoint is public for this local academic demo. Do not expose it to untrusted production traffic without adding a verified driver identity mechanism.
- Acceptance now locks the emergency row before locking the individual request row, ensuring competing accepts use a consistent lock order and avoiding a deadlock while cancelling the remaining offers.
- Control Room `Pending Dispatch` KPI is pinned to `0` as requested.
