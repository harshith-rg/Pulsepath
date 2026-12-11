# AidFlow live driver-response synchronization update

## Changes
- New dispatch offers in simulated demo mode are automatically accepted after 2.5 seconds through the existing `acceptAttempt()` service workflow.
- The acceptance uses the exact `attemptId` created by `offerNext()`. It does not select or generate a different ambulance in the dashboard.
- `acceptAttempt()` persists the accepted attempt, assigned ambulance, busy ambulance status, hospital recommendation, emergency `assigned` status and hospital pre-alert using the existing transaction.
- Driver Response Management now renders only the records returned by `/admin/dispatch-responses`; presentation-only historical allocations have been removed.
- Removed the `Historical assignment · simulated` label from the case column.

## Run
1. Extract this project into a new folder.
2. Install root and backend dependencies if needed (`npm install` in the root and `npm install` in `backend`).
3. Keep `SIMULATION_ENABLED=true` in `backend/.env` for the demo auto-accept behavior.
4. Restart all AidFlow processes (`npm run dev`).
5. Report a new emergency through port 5174. Dispatch selects the ambulance; after about 2.5 seconds the same ambulance should appear as Accepted on port 5173 `/driver-response`.

## Notes
- This is a simulated driver-response mode for the AidFlow demo. It records acceptance in PostgreSQL via the normal acceptance service; it does not represent a real driver's consent or a live ambulance dispatch.
- Build/typecheck could not be completed in this environment because dependency installation timed out. Run `npm run typecheck` locally after dependencies are installed.
