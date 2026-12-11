# AidFlow update — 4 December 2026

## Driver Response auto-accept behavior

- In simulation mode, dispatch now chooses a random candidate from the eligible ambulance list.
- Demo ambulances marked busy/offline are made available again only when they are not assigned to an active emergency.
- If every demo ambulance is serving an active case, the simulation creates a clearly labelled virtual demo ambulance near the new pickup location. It is stored in PostgreSQL and receives a normal dispatch attempt; the dashboard does not invent an ambulance assignment.
- New simulated offers are automatically accepted through the existing `acceptAttempt` workflow. Newly reported cases therefore appear as `Accepted` with the persisted ambulance number.
- Synthetic demo units without a linked user display `Demo Auto-Accept Driver`.
- The existing rejection/reassignment history is retained; the new-case auto-response no longer randomly rejects newly reported cases.

## Important

This behavior is only for the project's simulation mode (`SIMULATION_ENABLED=true`). Virtual ambulances are demo records, not real emergency vehicles or real driver responses.

## Verification

The ZIP archive was checked for integrity. A full TypeScript build/integration test could not be completed in this environment because backend dependencies were not present in the local npm cache.
