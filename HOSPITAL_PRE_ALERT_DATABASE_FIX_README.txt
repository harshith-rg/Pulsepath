AIDFLOW HOSPITAL PRE-ALERT DATABASE FIX

What this update changes
- The user-side Ambulance Dispatch page now calls the backend pre-alert endpoint once the simulated ambulance is assigned and a hospital is selected.
- The backend saves the pre-alert in PostgreSQL before emitting the Socket.IO alert event.
- The Control Room Pre-alert page loads persisted records and refreshes on the hospital alert event (with its existing polling fallback).
- Migration 006 repairs missing alert columns/indexes and backfills qualifying older emergencies that already have both an assigned ambulance and hospital.
- No database reset or deletion is performed.

Apply the database migration
1. Back up the aidflow database in pgAdmin first (right-click aidflow > Backup).
2. Open PowerShell in the project root.
3. Run: npm --prefix backend run db:migrate
4. Restart the project: npm run dev

Important
- This migration can only backfill previous cases that are already stored in PostgreSQL with both hospital_id and assigned_ambulance_id. It cannot reconstruct older frontend-only demo cases that were never saved to PostgreSQL.
- Keep using the same database configured by backend/.env (DATABASE_URL).
- Do NOT run db:reset.
