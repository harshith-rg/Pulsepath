<div align="center">

# 🚑 AidFlow

### AI-Based Smart Ambulance Emergency Response & Hospital Recommendation System

*From an emergency call to a hospital handover — reported, dispatched, routed and tracked live.*

![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-Express-339933?logo=node.js&logoColor=white)
![Python](https://img.shields.io/badge/Python-FastAPI-009688?logo=fastapi&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-realtime-010101?logo=socketdotio&logoColor=white)
![Status](https://img.shields.io/badge/status-academic%20prototype-orange)

</div>

> ## ⚠️ Academic demonstration notice
> AidFlow is a **college academic prototype** (Global Academy of Technology, Dept. of CSE – AIML).
> **Everything is simulated.** It does **not** place real phone calls, does **not** contact real emergency numbers (108 / 112 / 911) and does **not** dispatch real vehicles. The helpline number `1800-000-0000` is a dummy, ambulances and drivers are demo data, GPS is synthetic, and hospital bed/ICU availability is **unknown** (never claimed live). ETAs are estimates. **Never use this for a real emergency, and do not expose the demo backend or Control Room to the public internet.**

---

## Table of contents

1. [What is AidFlow?](#1-what-is-aidflow)
2. [Features](#2-features)
3. [The end-to-end workflow](#3-the-end-to-end-workflow)
4. [Architecture](#4-architecture)
5. [Tech stack](#5-tech-stack)
6. [Project structure](#6-project-structure)
7. [Getting started](#7-getting-started)
8. [Configuration](#8-configuration)
9. [Using the app (demo walkthrough)](#9-using-the-app-demo-walkthrough)
10. [How the smart parts work](#10-how-the-smart-parts-work)
11. [API overview](#11-api-overview)
12. [Real-time events](#12-real-time-events)
13. [Database](#13-database)
14. [Testing](#14-testing)
15. [Troubleshooting](#15-troubleshooting)
16. [Security & privacy notes](#16-security--privacy-notes)
17. [Limitations & roadmap](#17-limitations--roadmap)
18. [Documentation index](#18-documentation-index)
19. [Team & acknowledgements](#19-team--acknowledgements)

---

## 1. What is AidFlow?

In an emergency, minutes matter. Callers panic, operators juggle phones and maps, drivers need clear instructions, and hospitals get no warning before a patient arrives.

**AidFlow connects all four sides in one flow:**

| Who | What AidFlow gives them |
|---|---|
| **Caller / patient** | A simple AI-guided call that collects the emergency details and location, then a live tracking page with a case ID |
| **Control Room operator** | An instant alert, a live case feed, a satellite map with traffic, nearby hospitals and ambulances |
| **Ambulance driver** | A dispatch offer with a response timer, accepted through the API or a simulated phone call (press `1`) |
| **Hospital** | A **pre-alert** with the patient, ambulance and ETA *before* the ambulance arrives |

Behind this sit a **dispatch engine** (ranks and offers the nearest ambulance), a **hospital recommender** (filters and ranks hospitals), and a **road router** (Dijkstra / A\* over the Bengaluru road network), all kept in sync over **Socket.IO**.

---

## 2. Features

**Emergency intake**
- 🎙️ **AI Call** on the user website: a guided conversation (the rule-based extractor works offline; an LLM extractor is optional) that captures emergency type, severity, name, phone and location
- 📍 Browser GPS capture with a map for checking the location
- ♿ A manual accessibility form as an alternative to the AI call
- 🔁 Duplicate-report protection and per-endpoint rate limiting

**Control Room** (`/control-room`)
- 🔔 Compact red **live alert toast** with optional chime, *Dismiss* and *View details* (auto-closes after 9 s)
- 📋 Live case feed with status timeline
- 🛰️ **Satellite live-tracking map** (Esri imagery) with a traffic overlay (TomTom / Google when a key is set, otherwise a clearly-labelled *estimated* time-of-day model), hospitals and nearby ambulances
- 🏥 **Hospital routing**, **Pre-alerts**, **Driver response**, **Hospitals** and **Alerts** pages

**Dispatch**
- 🚑 Ranks available ambulances by ETA → distance → label and ignores units with stale GPS
- ⏱️ Server-enforced offer timeout with retries; **atomic accept** (10 simultaneous accepts → exactly one wins, nine get `409`)
- 📞 Simulated telephony: outbound driver call, keypad `1` = accept, `2` = reject

**Routing & hospital recommendation**
- 🧭 A Python **FastAPI** service with **Dijkstra and A\*** over an OpenStreetMap road graph of Bengaluru
- 🏥 Hospitals are **filtered** (needs / specialties, data freshness), then **ranked** (ETA → beds → name), each with a plain-English reason
- 🔄 Automatic fallback: Python → OSRM → straight-line estimate, so a route is always returned

**Hospital pre-alerts**
- Created *inside* the driver-accept transaction, then pushed to the Control Room and the receiving hospital (`alert:new`)

**Tracking** (`/track/:caseId`)
- Timeline, assigned ambulance, ETA, recommended hospital, nearby hospitals, satellite map with a Dijkstra road route, and a cancel option
- Real-time case updates over Socket.IO

---

## 3. The end-to-end workflow

```mermaid
flowchart LR
    A[1 REPORT<br/>AI call on user site] --> B[2 RECORD<br/>case + alert saved]
    B --> C[3 NOTIFY<br/>Control Room alert]
    C --> D[4 DISPATCH<br/>nearest ambulance offered]
    D --> E[5 ACCEPT<br/>driver accepts offer]
    E --> F[6 RECOMMEND<br/>hospital chosen + pre-alert]
    F --> G[7 TRACK<br/>ambulance + status]
    G --> H[8 COMPLETE<br/>handed over, ambulance freed]
```

**Case status state machine**

```
waiting → offered → assigned → en_route → reached_patient → heading_to_hospital → handed_over → completed
                          (a case can also be cancelled, or return to waiting if an offer expires)
```

| Status | Meaning |
|---|---|
| `waiting` | Request saved, looking for an ambulance |
| `offered` | A driver is being contacted |
| `assigned` | A driver accepted (hospital recommended, pre-alert created) |
| `en_route` | Ambulance driving to the patient |
| `reached_patient` | Crew is with the patient |
| `heading_to_hospital` | Patient on board, driving to the recommended hospital |
| `handed_over` | Hospital team has taken over |
| `completed` | Finished; ambulance released and available again |

---

## 4. Architecture

```mermaid
flowchart TB
    subgraph Browser
      U[User website :5174<br/>AI call · tracking]
      C[Control Room :5173<br/>alerts · maps · pre-alerts]
    end
    subgraph Backend[Node / Express :4000]
      API[REST API]
      IO[Socket.IO]
      DE[Dispatch engine + scheduler]
      TEL[Simulated telephony]
    end
    PY[Python FastAPI :8000<br/>A* / Dijkstra · hospital ranking]
    DB[(PostgreSQL)]
    U -- REST --> API
    C -- REST --> API
    IO -- events --> U
    IO -- events --> C
    API --> DE
    DE --> TEL
    API -- /route, /recommend-hospital --> PY
    API --> DB
    DE --> DB
```

| Service | Port | Role |
|---|---|---|
| User website (Vite) | **5174** | AI call, manual form, tracking page |
| Control Room (Vite) | **5173** | Staff dashboard |
| Backend (Express + Socket.IO) | **4000** | REST API, dispatch, telephony simulation, real-time |
| Routing service (FastAPI) | **8000** | Road routing and hospital recommendation |
| PostgreSQL | 5432 | Cases, ambulances, hospitals, alerts, calls |

**Socket.IO rooms:** `role:admin` (Control Room) · `case:<code>` (a case's tracking page) · `driver:<id>` · `hospital:<id>`.

---

## 5. Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite (two separate apps), React Router 6, Leaflet / React-Leaflet, socket.io-client |
| Backend | Node.js, Express, TypeScript (`tsx`), Socket.IO, PostgreSQL (`pg`), Zod validation, JWT + bcrypt, Helmet, express-rate-limit, Pino logging |
| Routing service | Python 3, FastAPI, Uvicorn, Pydantic, OSMnx + NetworkX (road graph), NumPy |
| Testing | Vitest (backend and frontend) |
| Maps & data | OpenStreetMap road network, Esri satellite imagery, optional TomTom / Google traffic, curated Bengaluru hospital and demo-ambulance datasets |

---

## 6. Project structure

```
AidFlow/
├── src/                          # React frontends (user website + Control Room)
│   ├── pages/                    # ControlRoom, TrackCase, HospitalRouting, PreAlerts, DriverResponse, HospitalsPage…
│   ├── components/               # AICallScreen, LiveTrafficMap, DispatchTrafficMap, alert toast, map/…
│   ├── services/                 # autoDispatch, dijkstra, dispatchSim, roadGraph, traffic… (+ __tests__)
│   ├── api/ · realtime/          # REST client and Socket.IO client
│   └── main.tsx                  # routes for both apps
├── backend/
│   ├── src/
│   │   ├── modules/              # aicall, alerts, ambulances, auth, dispatch, driver, emergencies,
│   │   │                         # hospitals, routing, simulation, telephony, health
│   │   ├── realtime/             # Socket.IO setup and event emitters
│   │   ├── db/                   # pool, migrate, seed, reset, importHospitals
│   │   └── config/env.ts         # validated environment
│   ├── migrations/               # 001 … 006 SQL migrations
│   ├── tests/                    # Vitest integration tests (real PostgreSQL)
│   └── docs/                     # API_CONTRACT, EVENTS, DATA_MODEL, ROUTING, TELEPHONY, DISPATCH
├── services/routing-python/      # Python FastAPI routing + hospital recommendation
│   ├── app/                      # api, services (astar, dijkstra, hospital_filter, hospital_ranking…), data
│   ├── scripts/                  # setup_graph.py and measurement scripts
│   └── requirements.txt
├── public/                       # hospital and ambulance datasets, media
├── scripts/                      # calibrate-traffic.ts
├── docs/                         # AUDIT, CONTRACTS, CONTRIBUTING
├── START_HERE.md                 # short run guide
└── *_NOTES.md                    # development notes from earlier updates
```

---

## 7. Getting started

### 7.1 Prerequisites

| Tool | Version |
|---|---|
| Node.js | 18 or newer (LTS) |
| PostgreSQL | 13+ (16 recommended), running on port 5432 |
| Python | 3.11+ (for the routing service) |
| Git | any recent version |

### 7.2 Get the code

```bash
git clone https://github.com/harshith-rg/AidFlow.git
cd AidFlow
```

### 7.3 Install dependencies

```bash
npm install                     # frontend + dev tooling (project root)
npm --prefix backend install    # backend
```

### 7.4 Create the two environment files

Copy each example, then edit. **Never commit `.env` files.**

```bash
cp .env.example .env
cp backend/.env.example backend/.env
```

In `backend/.env` set at least:
- `DATABASE_URL` and `DATABASE_URL_TEST` with your own PostgreSQL password
- `JWT_SECRET`: any random string of 16 or more characters
- `SEED_DEMO_PASSWORD`: the password for all seeded demo accounts (8 or more characters)

The root `.env` normally needs only `VITE_API_MODE=real` and `VITE_API_URL=http://localhost:4000`.

### 7.5 Create and prepare the database

```bash
createdb aidflow                      # or create it in pgAdmin
npm --prefix backend run db:reset     # migrations + demo users + demo ambulances + hospitals
```

> ⚠️ `db:reset` **wipes the database**. On an existing database use `npm --prefix backend run db:migrate`, which applies only new migrations.

### 7.6 Set up the Python routing service (recommended)

```bash
python -m venv .venv
# Windows PowerShell:  .\.venv\Scripts\Activate.ps1
# macOS / Linux:       source .venv/bin/activate
pip install -r services/routing-python/requirements.txt
python services/routing-python/scripts/setup_graph.py   # one time, ~68 MB download of the Bengaluru road network
```

In `backend/.env` set `ROUTING_PROVIDER=python` and `PYTHON_ROUTING_URL=http://127.0.0.1:8000` to use it.
Without the Python service the backend falls back to straight-line estimates, so everything else still works.

### 7.7 Run

From the project root:

```bash
npm run dev:full      # user site + Control Room + backend + Python routing (virtual environment active)
# or
npm run dev           # the same without the Python service
```

| Service | URL |
|---|---|
| 🌐 User website (AI call) | http://localhost:5174/ |
| 🖥️ Control Room | http://localhost:5173/control-room |
| ⚙️ Backend health | http://localhost:4000/health |
| 🧭 Routing service health | http://localhost:8000/health |

Keep that terminal open while using AidFlow.

---

## 8. Configuration

### Backend (`backend/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | Backend port |
| `DATABASE_URL` / `DATABASE_URL_TEST` | none | Main and test PostgreSQL databases |
| `CORS_ORIGIN` | localhost 5173 and 5174 | Allowed frontend origins |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | none / `12h` | Auth tokens (secret of 16+ characters) |
| `SEED_DEMO_PASSWORD` | `ChangeMe123!` | Password for seeded demo accounts |
| `DISPATCH_TIMEOUT_MS` | `20000` | Time a driver has to respond |
| `DISPATCH_RADIUS_KM` | `50` | Ambulance search radius |
| `DISPATCH_RETRY_MS` / `DISPATCH_MAX_RETRIES` | `30000` / `5` | Retry policy when nobody accepts |
| `LOCATION_STALE_SECONDS` | `120` | Ambulances with older GPS are not dispatched |
| `HOSPITAL_STALE_MINUTES` | `60` | Older hospital bed data is ignored |
| `ROUTING_PROVIDER` | `graph` | `haversine` · `graph` · `osrm` · `ors` · `python` |
| `PYTHON_ROUTING_URL` | `http://127.0.0.1:8000` | Python service address |
| `ROUTING_SPEED_KMH` | `35` | Average speed used for ETA |
| `OSRM_URL`, `ORS_API_KEY` | empty | Optional external routing |
| `SIMULATION_ENABLED` | `true` | Enables the simulated GPS helpers |
| `TELEPHONY_PROVIDER` | `simulated` | Only `simulated` is accepted; real telephony is blocked on purpose |
| `AI_EXTRACTOR` | `rules` | `rules` works offline; `llm` needs `LLM_API_URL` + `LLM_API_KEY` |

### Frontend (root `.env`)

| Variable | Purpose |
|---|---|
| `VITE_API_MODE` | `real` to use the backend |
| `VITE_API_URL` | Backend URL (`http://localhost:4000`) |
| `VITE_GOOGLE_MAPS_API_KEY` *(optional)* | Google satellite and live traffic |
| `VITE_TOMTOM_API_KEY` *(optional)* | TomTom live traffic tiles and traffic-aware routes |
| `VITE_OVERPASS_URLS` *(optional)* | Overpass mirrors for road geometry |

With no traffic key the map shows a clearly labelled **estimated** traffic model.

---

## 9. Using the app (demo walkthrough)

Open two browser windows side by side.

1. **Control Room**: http://localhost:5173/control-room
2. **User website**: http://localhost:5174/. Start the **AI call**, describe an emergency (for example *"road accident near Koramangala, two injured"*), confirm your name, phone and location, and finish the call.
3. **Control Room** shows a red alert toast with type, severity, location and case ID. Click **View details**.
4. The user site opens the **tracking page** (`/track/EMG-2026-0001`): case timeline, nearby hospitals, the recommended hospital, and the satellite map. The tracking page also has an on-screen **Start Simulation** button that plays the ambulance journey along a Dijkstra road route.
5. The backend dispatch engine offers the case to the nearest available ambulance. Open **Driver response** in the Control Room to see offers and outcomes.
6. When a driver accepts, the **hospital recommendation** runs and a **pre-alert** is created. Open **Pre-alerts** and **Hospital routing** in the Control Room to see it.

### Playing the driver

There is no separate driver app yet, so a driver accepts through the API. Log in as a seeded driver, find the pending offer, then accept it:

```bash
# 1. log in (password = SEED_DEMO_PASSWORD from backend/.env)
curl -s -X POST http://localhost:4000/auth/login -H "Content-Type: application/json" \
  -d '{"email":"driver1@aidflow.demo","password":"<SEED_DEMO_PASSWORD>"}'

# 2. see pending offers (use the token from step 1)
curl -s http://localhost:4000/driver/requests -H "Authorization: Bearer <token>"

# 3. accept an offer (use its attemptId)
curl -s -X POST http://localhost:4000/dispatch/<attemptId>/accept -H "Authorization: Bearer <token>"

# 4. move the case forward step by step
curl -s -X PATCH http://localhost:4000/driver/cases/<caseId>/status \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -d '{"status":"en_route"}'
```

The simulated driver phone call can also be answered with `POST /calls/:id/dtmf` and `{"digit":"1"}` (accept) or `2` (reject).

**Seeded demo accounts** (created by `db:seed`, all use `SEED_DEMO_PASSWORD`):

| Role | Email |
|---|---|
| Admin / operator | `admin@aidflow.demo` |
| Hospital staff | `hospital@aidflow.demo` |
| Patient | `patient@aidflow.demo` |
| Drivers | `driver1@aidflow.demo` and onwards |

> The Control Room's read-only case feed and the `role:admin` socket room are intentionally **open without login** in this classroom prototype. See [Security](#16-security--privacy-notes).

---

## 10. How the smart parts work

### 10.1 Dispatch engine
1. A new emergency becomes a case in `waiting`.
2. Candidate ambulances must be `available`, have GPS newer than `LOCATION_STALE_SECONDS`, and be within `DISPATCH_RADIUS_KM`.
3. They are ranked by **ETA, then distance, then label**, and the best one gets an **offer** plus a simulated driver call.
4. Accepting runs in **one database transaction** with row locks, so double-accepts are impossible; losers get `409`.
5. If the timer runs out or the driver rejects, the scheduler moves to the next candidate, up to `DISPATCH_MAX_RETRIES`.

### 10.2 Hospital recommendation (Python service)
Hospitals are **filtered**, then the survivors are **ranked**:

1. **Filter**: a hospital must support *every* requested need; records with stale data have their bed numbers ignored.
2. **Distance and ETA**: road distance along the A\* route from the emergency to each hospital, converted to minutes with an average speed (no live-traffic claim).
3. **Rank**: smallest **ETA**, then most **beds**, then hospital **name** (A to Z), then hospital id as a final tie-breaker, so the same input always gives the same output.
4. **Explain**: each result carries a plain-language reason, such as *"0.34 km away, ~1 min estimated transit, unconfirmed bed capacity"*.

### 10.3 Road routing
- **Python service**: A\* (haversine heuristic) and Dijkstra over an OSMnx road graph, with snapping of points to the nearest road.
- **Node backend**: pluggable providers (`haversine`, `graph`, `osrm`, `ors`, `python`) with a fallback to a straight-line estimate.
- **Frontend**: the tracking and dispatch maps compute a Dijkstra road route with a traffic model on the client.
- Benchmark: `npm --prefix backend run routing:compare` shows A\* returning the **same distances as Dijkstra** while expanding fewer nodes.

### 10.4 Hospital pre-alerts
When a driver accepts, the pre-alert (patient, pickup, ambulance, hospital, ETA) is written in the **same transaction**; the `alert:new` event is sent only **after commit**, so nobody is alerted about something that was rolled back.

---

## 11. API overview

Base URL `http://localhost:4000`. Full reference: [`backend/docs/API_CONTRACT.md`](backend/docs/API_CONTRACT.md).

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| AI call | `POST /ai-calls/start` · `POST /ai-calls/:id/turn` · `POST /ai-calls/:id/finalize` · `POST /ai-calls/:id/abandon` · `GET /track/:token` |
| Emergencies | `GET /emergencies` · `GET /emergencies/:id` · `POST /emergencies/:id/complete` · `GET /control-room/cases` · `GET /control-room/cases/:id` |
| Dispatch | `POST /dispatch/:attemptId/accept` · `POST /dispatch/:attemptId/reject` |
| Driver | `GET /driver/requests` · `PATCH /driver/cases/:id/status` |
| Hospitals | `GET /hospitals` · `GET /hospitals/recommend` · `GET/PATCH /hospitals/:id/status` · `GET /hospitals/:id/incoming` · `POST /hospitals/:id/ack/:caseId` |
| Routing | `POST /routing/route` · `POST /routing/calculate-routes` · `POST /routing/recommend-hospital` · `GET /routing/cases/:id/routes` |
| Pre-alerts and alerts | `POST/GET /pre-alerts` · `GET /alerts` · `PATCH /alerts/:id/acknowledge` |
| Ambulances | `GET /ambulances` |
| Telephony (simulated) | `GET /telephony/config` · `POST /calls/incoming` · `POST /calls/:id/answer` · `POST /calls/:id/register-emergency` · `POST /calls/:id/dtmf` · `POST /calls/:id/end` · `GET /calls` |
| Simulation | `POST /simulation/ambulances/:id/follow-case` and a stop endpoint (admin) |
| Auth | `POST /auth/register` · `POST /auth/login` · `GET /auth/me` |

**Python routing service** (`http://localhost:8000`, interactive docs at `/docs`):
`GET /health` · `POST /recommend-hospital` · `POST /route` · `GET /api/demo/hospitals` · `POST /api/demo/route`

Example recommendation request:

```json
POST /recommend-hospital
{
  "origin": { "lat": 12.9352, "lng": 77.6245 },
  "needs": ["trauma"]
}
```

---

## 12. Real-time events

Socket.IO on port 4000. Catalogue: [`backend/docs/EVENTS.md`](backend/docs/EVENTS.md).

| Event | Sent to | Meaning |
|---|---|---|
| `case:created` | `role:admin` | A new emergency was recorded |
| `alert:new` | `role:admin`, `hospital:<id>` | New alert, including hospital pre-alerts |
| `case:status` | `role:admin`, `case:<code>` | The case moved to a new status |
| `ambulance:location` | admin and case rooms | Live ambulance position |
| `dispatch:offered` / `accepted` / `rejected` / `timeout` / `reassigned` | `driver:<id>`, admin | Dispatch offer lifecycle |
| `call:incoming` / `transcript` / `updated` / `ended` | `role:admin` | Simulated call and AI-call transcript updates |
| `hospital:incoming` | `hospital:<id>` | A patient is on the way to this hospital |

---

## 13. Database

The schema is managed by ordered SQL migrations in `backend/migrations/`:

| Migration | Purpose |
|---|---|
| `001_init` | Users, ambulances, hospitals, emergencies, status history |
| `002_calls_and_dispatch` | Call sessions and dispatch attempts |
| `003_ai_call_intake` | AI call transcripts and intake fields |
| `004_ai_call_alert_compatibility` | Alert schema compatibility for AI calls |
| `005_hospital_pre_alerts` | Hospital pre-alert columns and unique index on alerts |
| `006_hospital_pre_alert_repair` | Repairs older pre-alert data |

Run these from the project root:

```bash
npm --prefix backend run db:migrate           # apply new migrations only (safe)
npm --prefix backend run db:reset             # DROP + recreate + seed (destructive)
npm --prefix backend run db:seed              # seed demo users and ambulances
npm --prefix backend run db:import-hospitals  # import the hospital directory
```

---

## 14. Testing

| Suite | Command | Covers |
|---|---|---|
| Backend (Vitest, real PostgreSQL) | `npm --prefix backend test` | dispatch and concurrency, routing, emergencies, ambulances, telephony, auth, sockets, health |
| Frontend (Vitest) | `npm run test:frontend` | Dijkstra, dispatch assignment, routing and traffic services |
| Type checks | `npm run typecheck` | Frontend and backend TypeScript |
| Build | `npm run build` | Production frontend build |

Create the test database once with `createdb aidflow_test`; the backend tests reset only that database and never touch `aidflow`.

**Current status of this branch:** frontend 31 of 31 tests pass and both type checks pass. Backend: 68 of 69 tests pass. Two test files are out of date and need updating (`tests/socket.test.ts` still expects the admin socket to reject anonymous connections, which this prototype now allows on purpose, and `src/modules/aicall/aicall.test.ts` uses an older test runner import).

---

## 15. Troubleshooting

| Symptom | Fix |
|---|---|
| Case stays on "Contacting nearest ambulance" | Nobody has accepted the offer. Accept it as a driver (see [Playing the driver](#playing-the-driver)) or press `1` on the simulated call; unanswered offers time out and retry |
| "Python routing unavailable; using haversine estimate" | The routing service is not running, or the road graph is not installed. Run `setup_graph.py` and start with `npm run dev:full`. The app still works with straight-line estimates |
| Blank map tiles | The browser needs internet for Esri / OpenStreetMap tiles and traffic |
| `Invalid environment configuration` on backend start | A required value is missing in `backend/.env` (`DATABASE_URL`, `JWT_SECRET` of 16+ characters) |
| CORS errors in the browser | Add your frontend origin to `CORS_ORIGIN` |
| Port already in use | Another process holds 4000 / 5173 / 5174 / 8000. Stop it or change the port |
| `Activate.ps1` not found on Windows | Run each command on its own line: `python -m venv .venv`, then `.\.venv\Scripts\Activate.ps1` |
| `429 Too Many Requests` while testing | Wait a minute; AI-call endpoints are rate limited |

---

## 16. Security & privacy notes

- **Prototype access model:** the Control Room read-only case feed and the `role:admin` socket room are open without login on purpose, for classroom use. Restore employee authentication before any wider use.
- Operational endpoints (ambulances, calls, hospital status, driver actions) need a JWT and a role; passwords are bcrypt-hashed.
- Helmet security headers, a CORS allow-list, request validation (Zod) and rate limiting are enabled.
- Real telephony providers are **blocked by configuration**; only the simulated provider is accepted.
- Never commit `.env` files, API keys or database passwords; `.gitignore` excludes them.
- Case data in the demo is fictional. Do not enter real personal information.

---

## 17. Limitations & roadmap

**Known limitations**
- Telephony, drivers, GPS and the fleet are simulated; there is no real device or phone network.
- There is no driver web app yet; drivers accept through the API or the simulated call endpoint.
- Hospital bed and ICU availability is *unknown*, not live.
- ETA is distance based. Live traffic is only used for the map overlay and optional client-side route display.
- The tracking page runs its own on-screen simulation, which is separate from the real backend case status.
- The road graph download needs internet and about 68 MB of disk.
- The Python service has no automated tests in this repository yet.

**Ideas for next steps**
- A driver web app (and later a mobile app) with live GPS
- A demo autopilot so simulated crews accept offers and finish journeys by themselves
- Make the tracking page follow the real backend status
- Real hospital capacity feeds and acknowledgements
- Authentication for the Control Room
- Live-traffic-aware ETA in the Python service
- Continuous integration (GitHub Actions) running the frontend, backend and Python checks

---

## 18. Documentation index

| Document | What's inside |
|---|---|
| [`START_HERE.md`](START_HERE.md) | Short run guide |
| [`backend/docs/API_CONTRACT.md`](backend/docs/API_CONTRACT.md) | REST API reference |
| [`backend/docs/EVENTS.md`](backend/docs/EVENTS.md) | Socket.IO events and rooms |
| [`backend/docs/DATA_MODEL.md`](backend/docs/DATA_MODEL.md) | Database schema |
| [`backend/docs/ROUTING.md`](backend/docs/ROUTING.md) | Routing providers, Dijkstra vs A\* |
| [`backend/docs/DISPATCH.md`](backend/docs/DISPATCH.md) | Dispatch engine and concurrency |
| [`backend/docs/TELEPHONY.md`](backend/docs/TELEPHONY.md) | Simulated telephony and driver keypad responses |
| [`docs/CONTRACTS.md`](docs/CONTRACTS.md) | Team technical agreement |
| [`docs/AUDIT.md`](docs/AUDIT.md) | System audit and component status |
| [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) | Engineering guidelines |
| `*_NOTES.md` in the root | Notes from individual updates and fixes |

---

## 19. Team & acknowledgements

Built by students of the **Department of Computer Science & Engineering (AIML), Global Academy of Technology**.

| Member | Area |
|---|---|
| **Chiranthan** | Frontend and user interface |
| **Hema** | Backend, database and dispatch engine |
| **Harshith R G** | Routing, ETA and hospital recommendation |
| **Bindu** | Geolocation, movement simulation and tracking |

Map data © OpenStreetMap contributors · Satellite imagery © Esri, Maxar, Earthstar Geographics · Optional traffic © TomTom / Google.

*Academic prototype, for educational and demonstration use only.*
