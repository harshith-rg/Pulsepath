# AidFlow Driver Response – Five Ambulance Timer and Random Acceptance

## Changes
- In simulation mode, dispatch now fills a request batch to five unique ambulance records even when fewer than five real/demo ambulances are currently available. Added entries are explicitly marked as test/simulation ambulances and use coordinates close to the reported pickup point.
- All five offers are persisted with the same 20-second expiry and emitted to the Driver Response page and Control Room.
- The automatic simulated response waits five seconds before choosing one offer at random. This leaves the five pending offers and their individual 20-second countdowns visible before the winning offer is accepted.
- Acceptance continues through the normal transactional `acceptAttempt` path. The accepted ambulance is persisted as `assigned_ambulance_id` and `dispatch_assignee_id`; every other pending offer is cancelled immediately and broadcast as terminated.
- The Driver Response page already renders an individual remaining-seconds countdown/progress bar for each pending ambulance row; the five-offer batch now ensures the list is populated for each simulation case.

## Validation
- Backend TypeScript typecheck was attempted but the provided `node_modules` installation is incomplete and reports missing type definition packages (`react`, `leaflet`, `geojson`, Babel types, etc.). No source-level type error was reported before this dependency-resolution failure.
- Please run `npm install` from the project root, then `npm run typecheck`, and test a newly reported emergency on ports 5173 and 5174.
