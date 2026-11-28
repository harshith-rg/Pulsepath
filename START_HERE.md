# Start Here — AidFlow AI Call + Control Room

## Run the complete project

1. Extract this ZIP and open the `AidFlow_Integrated` folder in VS Code.
2. In the project root terminal, run `npm install`.
3. Run `cd backend` and then `npm install`.
4. Configure the two environment files using the matching `.env.example` files:
   - `AidFlow_Integrated/.env`
   - `AidFlow_Integrated/backend/.env`
5. Make sure PostgreSQL is running and the `aidflow` database exists.
6. If this is a fresh database, run `npm run db:reset` from the `backend` folder once. This resets the demo database. If you are updating an already initialized AidFlow database, do not reset it; run `npm run db:migrate` from `backend` to apply new migrations.
7. Set up the Python routing service (hospital recommendation + A* road routing) from the project root:
   - Create and activate a virtual environment (`python -m venv .venv`, then `.\.venv\Scripts\Activate.ps1` on Windows or `source .venv/bin/activate` on macOS/Linux).
   - `pip install -r requirements.txt`
   - `python scripts/setup_graph.py` once, to download the Bengaluru road network (about 68 MB, needs internet). Without it the backend still works but uses straight-line distance estimates instead of road routes.
8. With the virtual environment still active, run `npm run dev` from the project root. It starts all four services: User website (5174), Control Room (5173), backend (4000) and Python routing (8000). If Python is not set up, the other three keep running and the backend falls back to straight-line estimates.
9. Keep that terminal open while using AidFlow.

## What happens after an emergency is reported

This demo has no driver app, so simulated ambulance crews play that role (`DEMO_AUTOPILOT=true` in `backend/.env`, the default):

1. The dispatch engine offers the case to the nearest available demo ambulance.
2. About 4 seconds later the simulated crew accepts. Hospital recommendation runs at this point.
3. The ambulance drives to the patient on the map, then to the recommended hospital. The case moves through: assigned → on the way → reached patient → heading to hospital → handed over → completed.
4. The ambulance is released and becomes available again.

The User tracking page and the Control Room both update live. Set `DEMO_AUTOPILOT=false` to switch the simulated crews off.

## Open the applications

- User AI Call website: http://localhost:5174/
- Employee Control Room: http://localhost:5173/control-room
- Backend health: http://localhost:4000/health

## Emergency notification

When an AI Call is finalized on the User website, the shared backend sends the new emergency to the Control Room over Socket.IO. The Control Room displays a compact red notification near the left side of the screen. It shows the emergency type, severity, location and case ID, and offers Dismiss and View details actions. It closes automatically after 9 seconds.

A Sound on/off control stays visible near the notification area. Click once inside the Control Room (or on the sound control) to allow browser audio. Alert sound can be blocked by browser autoplay settings until the page has been interacted with.

## Updating an existing local installation

If you already configured AidFlow in another extracted folder, you can copy these two private files into this version rather than creating them again:

- Existing root `.env` → new `AidFlow_Integrated/.env`
- Existing `backend/.env` → new `AidFlow_Integrated/backend/.env`

Do not share these files; they contain local database credentials and a JWT secret. Your PostgreSQL database is separate from the ZIP, so you do not need to reset it just to install this source-code update.

## Academic demonstration notice

AidFlow is a simulated academic prototype. It does not contact real emergency numbers or dispatch real ambulances. Do not use it for real emergencies or expose the demo backend/control room publicly.
