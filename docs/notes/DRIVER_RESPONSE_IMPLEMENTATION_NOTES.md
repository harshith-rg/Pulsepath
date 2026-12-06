# Driver Response module update

This update adds a Driver Response page to the existing Control Room application and connects it to the existing PostgreSQL dispatch-attempt records and Socket.IO dispatch lifecycle.

## Included
- New `/driver-response` Control Room route and sidebar item.
- Summary counts derived from persisted dispatch attempts.
- Live response table with case/ambulance/driver search, status filtering, sorting, deadline countdown, response time and rejection note display.
- Per-case attempt timeline showing successive offers and their outcomes.
- New backend `GET /admin/dispatch-responses` read endpoint.
- Admin-room Socket.IO emissions for offers, acceptance, rejection, timeout and reassignment, while preserving the existing driver events and dispatch workflow.
- Mock API implementation returns an empty response list.

## Existing backend workflow reused
Driver accept/reject endpoints, database `dispatch_attempts`, timeout scheduler and `offerNext` candidate selection remain the source of truth. No second dispatch engine or database migration was introduced.

## Important scope note
This iteration implements monitoring and response-history visibility, not every item in the full feature brief. In particular, the page does not yet include the manual reassignment modal, date-range filtering/pagination, or a separate case-detail drawer. The admin monitor endpoint follows the existing local Control Room route convention (the existing Control Room case-list endpoints are also unauthenticated); add production admin authentication before public deployment.

## Validation
A full typecheck could not be completed in this environment because dependency installation timed out and left incomplete type-definition packages in `node_modules`. Run `npm ci` from the project root and then `npm run typecheck` and `npm test` locally before replacing the working project.
