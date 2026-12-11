# AidFlow Driver Response – 20-second countdown and random acceptance

- Every new dispatch offer now has a fixed 20-second expiry.
- The Driver Response page displays the remaining time for each pending ambulance and updates the countdown every second with a gradually shrinking progress bar.
- In the academic demo simulation, one ambulance is selected randomly and automatically accepts after a randomized 8–14 second visible response period.
- Acceptance uses the existing transactional `acceptAttempt` flow. The winning ambulance is assigned, all other pending requests are marked `cancelled` (shown as Terminated), their timeout timers are cancelled, and updates are broadcast to the Driver Response page and Control Room.
- No database reset is required. Restart the backend after applying the source update.

## Validation

Run `npm install`, then `npm run typecheck` and `npm test` from the project root. Report a new emergency and verify the countdown begins at 20 seconds, one random ambulance is accepted, and the other requests become Terminated.
