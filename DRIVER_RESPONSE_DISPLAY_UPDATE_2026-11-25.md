# Driver Response display update — 25 Nov 2026

## Changes
- The admin response endpoint still selects the 20 most recently reported distinct emergency cases and includes their real dispatch attempts.
- The ambulance lookup now falls back to `emergencies.assigned_ambulance_id` when an emergency has an assigned ambulance but no matching offer row, so the assigned vehicle/driver can be shown.
- The Driver Response table labels the offer column as **Offer sent** and shows the offer/deadline timestamps where available.
- For demo-flagged emergency cases that have no persisted dispatch attempts, the page displays six illustrative rejected-then-reassigned histories using the demo fleet. The first offer is marked Rejected and its response-time cell says Timeout; the second ambulance is shown as the reassignment and as Accepted with a generated 5–19 second demo response time.
- The demo examples are presentation-only. They do not write to PostgreSQL, change live dispatch assignment, or overwrite real accepted/rejected/timeout outcomes. Real incoming emergencies and real dispatch attempts continue to come from PostgreSQL.

## Notes
- Live assigned ambulance numbers are sourced from the persisted assigned ambulance or dispatch attempt.
- If the database does not contain demo-flagged cases without offers, the illustrative rejected/reassigned examples will not be generated. This is intentional so live cases are not given fabricated driver responses.
- Dependencies were not installed in this environment, so a full TypeScript/Vite build could not be completed here. Run `npm ci`, then `npm run build` locally.
