# Driver Response: persistent assignment, acceptance and reassignment

## Why the dashboard showed "Awaiting ambulance"
The response endpoint creates a `not_dispatched` row when an emergency has no `dispatch_attempts` record. Dispatch candidate selection previously required fresh GPS telemetry and a strict radius match, so imported demo fleet rows with stale telemetry could leave new cases without an offer. In addition, the demo auto-accept hook only runs after an offer is created.

## Changes
- In simulation mode, candidate selection falls back to available ambulances with valid Bengaluru coordinates when GPS telemetry is stale; it still excludes ambulances already attempted for that case.
- If all demo ambulances are marked busy, only vehicles not linked to an active emergency are released back to available.
- Demo-mode candidate ranking does not discard the imported fleet solely due to the demo radius setting.
- Newly created offers use the normal persisted `acceptAttempt()` workflow after a short simulated response delay.
- Four predictable cases in each twenty-case window (case-code numeric suffix divisible by five) simulate one rejection and then use the normal `rejectAttempt()` -> `offerNext()` reassignment workflow. The subsequent offer is accepted.
- On backend startup, the latest 20 unassigned emergencies in `waiting` or `offered` state are reconciled: existing pending offers receive a simulated response, and cases without an offer are dispatched.
- The Driver Response API marks subsequent attempts as reassigned, while showing the exact ambulance ID and driver from the database attempt record.

## Run
1. Extract into a new folder.
2. Copy `backend/.env.example` to `backend/.env` and configure the existing PostgreSQL connection. Keep `SIMULATION_ENABLED=true` for the demo.
3. Run `npm install` in the project root and in `backend`.
4. Stop all previously running AidFlow processes.
5. Run `npm run dev` from the project root.
6. Wait several seconds after backend startup for the latest unassigned cases to be reconciled, then refresh `http://localhost:5173/driver-response`.

## Important
This is a simulated driver response for a project demonstration. It writes the acceptance/rejection and ambulance assignment through AidFlow's PostgreSQL workflow; it is not a real driver's consent or a real emergency dispatch. The fallback behavior is gated by `SIMULATION_ENABLED` and is intended for the demo fleet only.
