# AidFlow update — emergency IDs and driver response timer

## Changes
- Added a database trigger migration (`008_emergency_case_sequence_guard.sql`) that serializes emergency ID allocation, reconciles the sequence with existing case IDs, and assigns the next `EMG-YYYY-NNNN` value. This prevents repeated IDs after database imports/restores and avoids concurrent insert collisions.
- Hardened the frontend mock-mode ID counter so it reconciles the saved counter with the highest emergency ID already stored in the browser.
- Increased the driver response window to 30 seconds. Backend configuration enforces a 30-second minimum even when an older local `.env` still contains `DISPATCH_TIMEOUT_MS=20000`.
- Updated the mock retry deadline and `.env.example` to 30 seconds.

## Applying the update
1. Replace the old project folder with this updated project (keep your existing database and `.env` file).
2. In PowerShell, open the `backend` folder and run `npm run db:migrate` once. This applies migration 008 without deleting existing emergency records.
3. Restart the backend and both Vite apps (`npm run dev` from the project root).
4. Report two new test emergencies and confirm their IDs increment. In Driver Response Management, confirm each pending offer shows a 30-second response window.

Do not run `db:reset`; it deletes and rebuilds the development database.

## Additional repair for databases that already recorded migration 008

Migration `009_emergency_case_sequence_repair.sql` reinstalls the database trigger and realigns the sequence with the highest existing case number. It is safe to run on databases that already applied migration 008 and does not delete emergency records. From the project root, run:

```powershell
cd backend
npm run db:migrate
```

Then restart the backend and frontend applications. The next newly created emergency should receive the number immediately after the highest existing `EMG-YYYY-NNNN` case for the current year.
