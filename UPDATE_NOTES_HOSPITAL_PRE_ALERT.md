# AidFlow – Hospital Pre-alert Update

## What changed

- Ambulance assignment in the Control Room now creates a backend hospital pre-alert for the selected/recommended hospital.
- Both automatic nearest-ambulance assignment and manual ambulance assignment send the pre-alert.
- The backend stores the pre-alert in `alerts.metadata` so it survives page refreshes and separate browser ports.
- The Control Room Pre-alert page (`/pre-alerts`) reads the saved backend records and listens for the Socket.IO `alert:new` event. It also refreshes periodically as a recovery path.
- The pre-alert contains the case ID, emergency category/severity, patient/caller name and phone, pickup location, assigned ambulance, selected hospital, and ETA.
- Backend driver acceptance also creates/updates the same pre-alert, with duplicate protection.
- Acknowledgement is saved in the backend.

## One-time database migration

Run this from the project root:

```powershell
cd backend
npm run db:migrate
cd ..
```

This applies `005_hospital_pre_alerts.sql`. It adds a JSONB metadata column and indexes only. It does **not** reset or delete emergency, ambulance, or hospital data. Do not run `db:reset` for this update.

## Start the project

From the project root:

```powershell
npm run dev
```

Open:

- User webpage: `http://localhost:5174`
- Control Room: `http://localhost:5173`
- Pre-alert register: `http://localhost:5173/pre-alerts`

## Expected test

1. Keep both pages and the backend running.
2. Submit a new emergency from the user webpage on port 5174.
3. In the Control Room on port 5173, allow automatic ambulance assignment to finish or assign an ambulance manually.
4. Once an ambulance is assigned and a destination hospital is available, open the Pre-alert page. The new record should appear without a manual refresh.
5. Refresh the page: the record should remain because it is stored in PostgreSQL.

## Important scope note

This update creates and displays a simulated AidFlow pre-alert inside the project and emits a hospital-room Socket.IO notification when the selected hospital matches a hospital in the backend database. It does not send an SMS, email, or external message to a real hospital; that requires a real hospital endpoint or messaging integration.
