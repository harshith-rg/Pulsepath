# Driver Response Management correction — 2026-12-03

## What changed
- Every unassigned emergency-history row older than 24 hours is now shown with a stable simulated ambulance allocation and Accepted status, instead of `Not assigned yet` / `Awaiting ambulance`. This applies to all such stale rows in the recent 20-case window, not just the first six.
- Recent live incidents (within 24 hours) and real persisted dispatch responses are left unchanged.
- Ambulance label, vehicle registration, driver name, and phone are selected from the project's Bengaluru synthetic fleet JSON (`public/bengaluru_ambulances_demo.json`). The case-to-ambulance mapping is deterministic, so it stays stable on refresh.
- Three additional historical cases show a rejected first offer followed by a second accepted ambulance, so the reassignment history is visible as two attempts. All other stale unassigned history cases display one accepted assignment.
- These historical allocations are clearly marked `Historical assignment · simulated`. They are presentation-only and are not written to PostgreSQL or represented as real driver responses.

## Important
This fixes the historical dashboard presentation. Newly reported emergencies continue to use the normal backend offer/accept/reject/timeout flow.
