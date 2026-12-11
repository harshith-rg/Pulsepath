# AidFlow UI updates — 10 December 2026

- Driver Response table now separates **Dispatch Sent** from **Driver Response** and no longer repeats “Offer sent”.
- Removed the Standstill item from the satellite-map traffic legend.
- The user tracking satellite map continues to use the shared `DispatchTrafficMap` component used by Ambulance Dispatch. During the hospital leg, it now refuses to draw the outbound ambulance-to-patient route as a fallback if the hospital route is not ready; this prevents a misleading route from being shown.
- Rejection reason display filters out the literal “Simulated demo” placeholder text.

## Dispatch fan-out feature status

The requested simultaneous broadcast to every eligible driver is not enabled in this update. The current backend schema and dispatch engine explicitly enforce one pending dispatch attempt per emergency (`one_pending_attempt_per_case` unique index), and the dispatch engine sends the next request only after rejection or timeout. Implementing simultaneous offers safely requires a coordinated database migration, acceptance transaction that cancels all competing pending attempts, timeout/rejection scheduler changes, and updates to driver request queries. A front-end-only box would misrepresent the actual backend state, so it was not added as a fake display.
