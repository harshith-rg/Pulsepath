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
14. [Testing & CI](#14-testing--ci)
15. [Troubleshooting](#15-troubleshooting)
16. [Security & privacy notes](#16-security--privacy-notes)
17. [Limitations & roadmap](#17-limitations--roadmap)
18. [Documentation index](#18-documentation-index)
19. [Contributing](#19-contributing)
20. [Team & acknowledgements](#20-team--acknowledgements)

---

## 1. What is AidFlow?

In an emergency, minutes matter. Callers panic, operators juggle phones and maps, drivers need clear instructions, and hospitals get no warning before a patient arrives.

**AidFlow connects all four sides in one flow:**

| Who | What AidFlow gives them |
|---|---|
| **Caller / patient** | A simple AI-guided call that collects the emergency details and location, then a live tracking page with a case ID |
| **Control Room operator** | An instant alert, a live case feed, a satellite map with live traffic and ambulance positions |
| **Ambulance driver** | A dispatch offer with a response timer, accepted from a driver page or by pressing `1` on a simulated phone call |
| **Hospital** | A **pre-alert** with the patient, ambulance and ETA *before* the ambulance arrives |

Behind this sit a **dispatch engine** (picks and offers the nearest ambulance), a **hospital recommender** (filters and ranks hospitals) and a **road router** (Dijkstra / A* over the Bengaluru road network) — all kept in sync over **Socket.IO**.

---

## 2. Features

**Emergency intake**
- 🎙️ **AI Call** on the user website: guided conversation (rule-based extractor works offline; an LLM extractor is optional) that captures emergency type, severity, name, phone and location
- 📍 Browser GPS capture plus a map pin for correcting the location
- ♿ Manual accessibility form as an alternative to the AI call
- 🔁 Duplicate-report protection and per-endpoint rate limiting

**Control Room**
- 🔔 Compact red **live alert toast** with optional chime, *Dismiss* and *View details* (auto-closes after 9 s)
- 📋 Live case feed, case details, status timeline
- 🛰️ **Satellite live-tracking map** (Esri imagery) with traffic overlay (TomTom / Google when keyed, otherwise an *estimated* time-of-day model), hospitals and nearby ambulances
- 🏥 **Hospital routing** page and **Pre-alerts** page, **Driver response** page and Alerts page

**Dispatch**
- 🚑 Ranks available ambulances by ETA → distance → label, ignoring units with stale GPS
- ⏱️ Server-enforced offer timeout with retries; **atomic accept** (10 simultaneous accepts → exactly one wins, nine get `409`)
- 📞 Simulated telephony: outbound driver IVR call, DTMF `1` = accept, `2` = reject
- 🤖 **Demo autopilot**: simulated crews accept offers and drive the whole journey so the app works end to end with no driver app

**Routing & hospital recommendation**
- 🧭 Python **FastAPI** service with **Dijkstra and A\*** over an OpenStreetMap road graph of Bengaluru
- 🏥 Hospitals are **filtered** (specialty needs, data freshness) then **ranked** (ETA → beds → name), each with a plain-English reason
- 🔄 Automatic fallbacks: Python → OSRM → haversine estimate, so the app never dead-ends

**Hospital pre-alerts**
- Created *inside* the driver-accept transaction, then pushed to the Control Room and the receiving hospital (`alert:new`)

**Tracking**
- 👤 Public tracking page `/track/:caseId` — timeline, assigned ambulance, ETA, recommended hospital, map, cancel option
- 🔴 Real-time updates over Socket.IO, following the real backend status through to *Completed*

---

## 3. The end-to-end workflow

```mermaid
flowchart LR
    A[1 REPORT<br/>AI call on user site] --> B[2 RECORD<br/>case + alert saved]
    B --> C[3 NOTIFY<br/>Control Room alert]
    C --> D[4 DISPATCH<br/>nearest ambulance offered]
    D --> E[5 ACCEPT<br/>driver presses 1 / accepts]
    E --> F[6 RECOMMEND<br/>hospital chosen + pre-alert]
    F --> G[7 TRACK<br/>live ambulance + status]
    G --> H[8 COMPLETE<br/>handed over, ambulance freed]
```

**Case status state machine**

```
waiting → offered → assigned → en_route → reached_patient → heading_to_hospital → handed_over → completed
                                  (a case can also be cancelled, or fall back to waiting if an offer expires)
```

| Status | Meaning |
|---|---|
| `waiting` | Request saved, looking for an ambulance |
| `offered` | An ambulance driver is being contacted |
| `assigned` | A driver accepted (hospital recommended, pre-alert sent) |
| `en_route` | Ambulance driving to the patient |
| `reached_patient` | Crew is with the patient |
| `heading_to_hospital` | Patient on board, driving to the recommended hospital |
| `handed_over` | Hospital team has taken over |
| `completed` | Workflow finished, ambulance released and available again |

---

## 4. Architecture

```mermaid
flowchart TB
    subgraph Browser
      U[User website :5174<br/>AI call · tracking]
      C[Control Room :5173<br/>alerts · map · pre-alerts]
    end
    subgraph Backend[Node / Express :4000]
      API[REST API]
      IO[Socket.IO]
      DE[Dispatch engine + scheduler]
      TEL[Simulated telephony]
      AP[Demo autopilot]
    end
    PY[Python FastAPI :8000<br/>A* / Dijkstra · hospital ranking]
    DB[(PostgreSQL)]
    U -- REST --> API
    C -- REST --> API
    IO -- events --> U
    IO -- events --> C
    API --> DE
    DE --> TEL
    AP --> DE
    API -- /recommend-hospital, /route --> PY
    API --> DB
    DE --> DB
```

| Service | Port | Role |
|---|---|---|
| User website (Vite) | **5174** | AI call, manual form, tracking page |
| Control Room (Vite) | **5173** | Staff dashboard (`/control-room`) |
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
| Testing | Vitest (backend + frontend), pytest (Python) |
| CI | GitHub Actions (frontend check, backend check with Postgres, Python check) |
| Maps & data | OpenStreetMap road network, Esri satellite imagery, optional TomTom / Google traffic, curated Bengaluru hospital + demo ambulance datasets |

---

## 6. Project structure

```
AidFlow/
├── src/                      # React frontends (user site + Control Room)
│   ├── pages/                # ControlRoom, TrackCase, HospitalRouting, PreAlerts, DriverResponse, DriverDashboard…
│   ├── components/           # AICallScreen, LiveTrafficMap, DispatchTrafficMap, alert toast, map/…
│   ├── services/             # autoDispatch, dijkstra, dispatchSim, roadGraph, traffic… (+ __tests__)
│   ├── api/client.ts         # REST + Socket.IO client
│   └── main.tsx              # routes for both apps
├── backend/
│   ├── src/
│   │   ├── modules/          # aicall, alerts, ambulances, auth, dispatch, driver, emergencies,
│   │   │                     # hospitals, routing, simulation (autopilot), telephony, health
│   │   ├── realtime/         # Socket.IO setup and event emitters
│   │   ├── db/               # pool, migrate, seed, reset, importHospitals
│   │   └── config/env.ts     # validated environment
│   ├── migrations/           # 001 … 008 SQL migrations (idempotent)
│   ├── tests/                # Vitest integration tests (real PostgreSQL)
│   └── docs/                 # API_CONTRACT, EVENTS, DATA_MODEL, ROUTING, TELEPHONY, DISPATCH
├── app/                      # Python FastAPI routing + hospital recommendation
│   ├── api/                  # routes and error handling
│   ├── services/             # astar, dijkstra, graph_loader, hospital_filter, hospital_ranking, distance_eta…
│   └── data/                 # hospitals_demo.json, graph cache (git-ignored)
├── tests/                    # pytest suite for the Python service
├── scripts/                  # setup_graph.py, calibrate-traffic.ts, measurement scripts
├── public/                   # hospital & ambulance datasets, media
├── docs/                     # audit, decisions, contracts, progress
├── CONTRACT.md               # Python service request/response contract
├── START_HERE.md             # short run guide
└── .github/workflows/        # CI
```

---

## 7. Getting started

### 7.1 Prerequisites

| Tool | Version |
|---|---|
| Node.js | 18 or newer (LTS) |
| npm | comes with Node |
| PostgreSQL | 13+ (16 recommended), running on port 5432 |
| Python | 3.11+ (for the routing service) |
| Git | any recent version |

### 7.2 Clone the right branch

```bash
git clone https://github.com/harshith-rg/AidFlow.git
cd AidFlow
git checkout integration        # the integrated, working branch (main may be stale)
```

### 7.3 Install dependencies

```bash
npm install                     # frontend + dev tooling (root)
npm --prefix backend install    # backend
```

### 7.4 Create the two environment files

Copy each example and edit it. **Never commit `.env` files.**

```bash
cp .env.example .env
cp backend/.env.example backend/.env
```

In `backend/.env` set at least:
- `DATABASE_URL` and `DATABASE_URL_TEST` for your local PostgreSQL password
- `JWT_SECRET` — any random string of 16+ characters
- the `DEMO_*_PASSWORD` values (each at least 8 characters) — required for seeding

The root `.env` normally just needs `VITE_API_MODE=real` and `VITE_API_URL=http://localhost:4000`.

### 7.5 Create and prepare the database

```bash
createdb aidflow                      # or create it in pgAdmin
npm --prefix backend run db:reset     # fresh DB: migrations + demo users + 12 demo ambulances + hospitals
```

> ⚠️ `db:reset` **wipes the database**. For an existing database run `npm --prefix backend run db:migrate` instead — it applies only new migrations.

### 7.6 Set up the Python routing service (recommended)

```bash
python -m venv .venv
# Windows (PowerShell):  .\.venv\Scripts\Activate.ps1
# macOS / Linux:         source .venv/bin/activate
pip install -r requirements.txt
python scripts/setup_graph.py         # one-time, ~68 MB download of the Bengaluru road network
```

Without the graph the app still works — it falls back to straight-line (haversine) estimates.

### 7.7 Run everything

With the virtual environment active, from the project root:

```bash
npm run dev
```

This starts all four services at once:

| Service | URL |
|---|---|
| 🌐 User website (AI call) | http://localhost:5174/ |
| 🖥️ Control Room | http://localhost:5173/control-room |
| ⚙️ Backend health | http://localhost:4000/health |
| 🧭 Routing service health | http://localhost:8000/health |

Keep that terminal open. If Python isn't set up, the other three services keep running.

---

## 8. Configuration

### Backend (`backend/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | Backend port |
| `DATABASE_URL` / `DATABASE_URL_TEST` | — | Main and test PostgreSQL databases |
| `CORS_ORIGIN` | localhost 5173/5174 | Allowed frontend origins |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | — / `12h` | Auth tokens (secret ≥ 16 chars) |
| `DISPATCH_TIMEOUT_MS` | `20000` | Time a driver has to respond |
| `DISPATCH_RADIUS_KM` | `50` | Ambulance search radius |
| `DISPATCH_RETRY_MS` / `DISPATCH_MAX_RETRIES` | `30000` / `5` | Retry policy when nobody accepts |
| `LOCATION_STALE_SECONDS` | `120` | Ambulances with older GPS are not dispatched |
| `ROUTING_PROVIDER` | `graph` (`python` in the example file) | `haversine` · `graph` · `osrm` · `ors` · `python` |
| `PYTHON_ROUTING_URL` | `http://localhost:8000` | Python service address |
| `OSRM_URL`, `ORS_API_KEY` | empty | Optional external routing |
| `SIMULATION_ENABLED` | `true` | Enables simulated GPS / telephony helpers |
| `DEMO_AUTOPILOT` | `true` | Simulated crews accept offers and complete journeys |
| `DEMO_AUTOPILOT_ACCEPT_MS` | `4000` | Delay before the simulated crew accepts |
| `TELEPHONY_PROVIDER` | `simulated` | Only `simulated` is allowed — real telephony is deliberately disallowed |
| `AI_EXTRACTOR` | `rules` | `rules` works offline; `llm` needs `LLM_API_URL` + `LLM_API_KEY` |
| `SEED_DEMO_PASSWORD`, `DEMO_*_PASSWORD` | — | Passwords for seeded demo accounts |

### Frontend (root `.env`)

| Variable | Purpose |
|---|---|
| `VITE_API_MODE` | `real` to use the backend |
| `VITE_API_URL` | Backend URL (`http://localhost:4000`) |
| `VITE_GOOGLE_MAPS_API_KEY` *(optional)* | Google satellite + live traffic |
| `VITE_TOMTOM_API_KEY` *(optional)* | TomTom live traffic tiles and traffic-aware routes |
| `VITE_OVERPASS_URLS` *(optional)* | Overpass mirrors for road geometry |

With no traffic key, the map shows a clearly-labelled **estimated** traffic model.

---

## 9. Using the app (demo walkthrough)

Open two browser windows side by side.

1. **Control Room** → http://localhost:5173/control-room
2. **User website** → http://localhost:5174/ → start the **AI call**, describe an emergency (e.g. *"road accident near Koramangala, two injured"*), confirm your name, phone and location, and finish the call.
3. **Control Room** shows a red alert toast with the type, severity, location and case ID. Click **View details**.
4. The user site opens the **tracking page** (`/track/EMG-2026-0001`). Watch the timeline:
   *Request received → Contacting nearest ambulance → Ambulance assigned → On the way → Reached you → Heading to hospital → Handed over → Arrival confirmed.*
5. About **4 seconds** after dispatch the simulated crew accepts. The **recommended hospital** and its reason appear, and a **pre-alert** is created for it.
6. Open **Pre-alerts**, **Hospital routing** and **Live tracking** in the Control Room to see the same case from the operator's side.
7. The ambulance finishes the case and becomes available again.

**Prefer to play the driver yourself?** Set `DEMO_AUTOPILOT=false` in `backend/.env`, restart, then open `/driver` and accept the offer, or press `1` on the simulated driver call.

**Seeded demo accounts** (created by `db:seed`; passwords come from your `backend/.env`):

| Role | Email |
|---|---|
| Admin / operator | `admin@aidflow.demo` |
| Hospital staff | `hospital@aidflow.demo` |
| Patient | `patient@aidflow.demo` |
| Drivers | `driver1@aidflow.demo` … `driver12@aidflow.demo` |

> The Control Room's read-only case feed and the `role:admin` socket room are intentionally **open without login** in this classroom prototype. See [Security](#16-security--privacy-notes).

---

## 10. How the smart parts work

### 10.1 Dispatch engine
1. A new emergency becomes a case in `waiting`.
2. Candidate ambulances must be `available`, have GPS newer than `LOCATION_STALE_SECONDS`, and be inside `DISPATCH_RADIUS_KM`.
3. They are ranked by **ETA, then distance, then label** and the best one gets an **offer** (`dispatch_attempts`, status `pending`) plus a simulated outbound driver call.
4. The driver accepts (DTMF `1` or the Accept button) → the accept runs in **one database transaction** with row locks, so double-accepts are impossible; losers get `409`.
5. If the timer runs out or the driver rejects, the scheduler moves on to the next candidate and retries up to `DISPATCH_MAX_RETRIES`.

### 10.2 Hospital recommendation (Python service)
A hospital is **filtered** first, then the survivors are **ranked**:

1. **Filter** — must support *every* requested need (specialty); records with stale data have their bed numbers ignored.
2. **Distance & ETA** — road distance along the A* route from the emergency to each hospital; ETA from distance and a configured average speed (no live-traffic claim).
3. **Rank** — smallest **ETA** first → most **beds** → hospital **name** (A–Z) → hospital id as the final tie-breaker, so the same input always gives the same output.
4. **Explain** — each result carries a plain-language reason (e.g. *"0.34 km away, ~1 min estimated transit, unconfirmed bed capacity"*).

The full request/response rules are in [`CONTRACT.md`](CONTRACT.md).

### 10.3 Road routing
- Python service: **A\*** (haversine heuristic) and **Dijkstra** over an OSMnx road graph, with snapping of points to the nearest road node.
- Node side: pluggable providers (`haversine`, `graph`, `osrm`, `ors`, `python`) with graceful fallback to a haversine estimate.
- Benchmark: `npm --prefix backend run routing:compare` shows A\* returns the **same distances as Dijkstra** while expanding fewer nodes.

### 10.4 Demo autopilot
There's no driver app in this demo, so `backend/src/modules/simulation/autopilot.ts` plays the ambulance crews: it keeps idle fleet GPS fresh, auto-accepts offers through the same DTMF path a real driver call uses, drives the ambulance along the routed path to the patient and then to the hospital, advances every status and releases the ambulance. It never runs in tests.

### 10.5 Hospital pre-alerts
When a driver accepts, the pre-alert row (patient, pickup, ambulance, hospital, ETA) is written in the **same transaction**; the `alert:new` event is emitted only **after commit**, so nobody is alerted about something that was rolled back.

---

## 11. API overview

Base URL `http://localhost:4000`. Full reference: [`backend/docs/API_CONTRACT.md`](backend/docs/API_CONTRACT.md).

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| AI call | `POST /ai-calls/start` · `POST /ai-calls/:id/turn` · `POST /ai-calls/:id/finalize` · `POST /ai-calls/:id/abandon` · `GET /track/:token` |
| Emergencies | `GET /emergencies` · `GET /emergencies/:id` · `POST /emergencies/:id/complete` · `GET /control-room/cases` · `GET /control-room/cases/:id` |
| Hospitals | `GET /hospitals` · `GET /hospitals/recommend` · `GET/PATCH /hospitals/:id/status` · `GET /hospitals/:id/incoming` · `POST /hospitals/:id/ack/:caseId` |
| Routing | `POST /routing/route` · `POST /routing/calculate-routes` · `POST /routing/recommend-hospital` · `GET /routing/cases/:id/routes` |
| Pre-alerts & alerts | `POST/GET /pre-alerts` · `GET /alerts` · `PATCH /alerts/:id/acknowledge` |
| Ambulances & driver | `GET /ambulances` · `GET /driver/requests` |
| Telephony (simulated) | `GET /telephony/config` · `POST /calls/:id/answer` · `POST /calls/:id/end` · `GET /calls` |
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
| `ambulance:location` | admin / case rooms | Live ambulance position |
| `dispatch:offered` / `accepted` / `rejected` / `timeout` / `reassigned` | `driver:<id>`, admin | Dispatch offer lifecycle |
| `call:incoming` / `transcript` / `updated` / `ended` | `role:admin` | Simulated call and AI-call transcript updates |
| `hospital:incoming` | `hospital:<id>` | A patient is on the way to this hospital |

---

## 13. Database

PostgreSQL schema is managed by ordered, idempotent SQL migrations in `backend/migrations/`:

| Migration | Purpose |
|---|---|
| `001_init` | Users, ambulances, hospitals, emergencies, status history |
| `002_calls_and_dispatch` | Call sessions and dispatch attempts |
| `003_ai_call_intake` | AI call transcripts and intake fields |
| `004_ai_call_alert_compatibility` | Alert schema compatibility for AI calls |
| `005_clean_hospital_text` | Cleans stray `\n` in hospital names and addresses |
| `006_ambulance_telemetry_source` | Tracks where ambulance GPS came from |
| `007_hospital_pre_alerts` | `hospital_id`, `metadata` and a unique pre-alert index on alerts |
| `008_hospital_pre_alert_repair` | Repairs older pre-alert data |

Useful commands (run from `backend/`, or with `npm --prefix backend`):

```bash
npm run db:migrate          # apply new migrations only (safe)
npm run db:reset            # DROP + recreate + seed (destructive)
npm run db:seed             # seed demo users and ambulances
npm run db:import-hospitals # import the hospital directory
```

---

## 14. Testing & CI

| Suite | Command | Covers |
|---|---|---|
| Backend (Vitest, real PostgreSQL) | `npm --prefix backend test` | dispatch, concurrency, routing, emergencies, ambulances, telephony, auth, sockets, AI call, autopilot |
| Frontend (Vitest) | `npm run test:frontend` | Dijkstra, dispatch assignment, routing and traffic services |
| Python (pytest) | `python -m pytest` | A*, Dijkstra, distance/ETA, filtering, ranking, API contract |
| Type checks | `npm run typecheck:all` | Frontend and backend TypeScript |
| Build | `npm run build` | Production frontend build |

Current state on `integration`: **backend 109 tests**, **frontend 31 tests**, **Python 696 passed / 46 skipped**.

Create the test database once: `createdb aidflow_test` (the backend tests reset it themselves; they never touch `aidflow`).

GitHub Actions runs on pull requests into `integration`: **frontend-check**, **backend-check** (with a Postgres service) and **python-check**.

---

## 15. Troubleshooting

| Symptom | Fix |
|---|---|
| Stuck at "Contacting nearest ambulance" | Make sure `DEMO_AUTOPILOT=true` and `SIMULATION_ENABLED=true`, the backend shows *"Demo driver autopilot started"*, and you ran `db:reset` or `db:migrate` |
| "Python routing unavailable; using haversine estimate" | The routing service isn't running or the graph isn't installed. Run `python scripts/setup_graph.py` and start `npm run dev` with the virtualenv active. The app still works with straight-line estimates |
| Blank map tiles | The browser needs internet for Esri/OSM tiles and traffic |
| `Invalid environment configuration` on backend start | A required value is missing in `backend/.env` (`DATABASE_URL`, `JWT_SECRET` ≥ 16 chars) |
| `Missing required environment variable DEMO_…_PASSWORD` on seed | Add every `DEMO_*_PASSWORD` (8+ chars) to `backend/.env` |
| CORS errors in the browser | Add your frontend origin to `CORS_ORIGIN` |
| Port already in use | Another process holds 4000 / 5173 / 5174 / 8000 — stop it or change the port |
| `Activate.ps1` not found on Windows | Run each command on its own line: `python -m venv .venv`, then `.\.venv\Scripts\Activate.ps1` |
| Rate-limit (`429`) while testing | Wait a minute — AI-call endpoints are limited (start 8/min, turns 60/min, tracking 120/min) |

---

## 16. Security & privacy notes

- **Prototype access model:** the Control Room read-only case feed and the `role:admin` socket room are open without login on purpose, for classroom use. Before any wider use, restore employee authentication on these.
- Operational endpoints (ambulances, calls, hospital status, alerts) require JWT + role checks; passwords are bcrypt-hashed.
- Helmet security headers, CORS allow-list, request validation (Zod) and rate limiting are enabled.
- Real telephony providers are **blocked by configuration**; only the simulated provider is accepted.
- Never commit `.env` files, API keys or database passwords. The repository `.gitignore` excludes them.
- Case data in the demo is fictional. Don't enter real personal information.

---

## 17. Limitations & roadmap

**Known limitations**
- Simulated telephony, drivers, GPS and fleet — no real devices or phone networks
- Hospital bed/ICU availability is *unknown*, not live
- ETA is distance-based; live traffic is only used for the map overlay and optionally for client-side route display
- The tracking page can also run its own on-screen *Start Simulation*; the real backend status always wins when it is further along
- Control Room assign / status buttons are not all wired to the backend yet
- Road graph download needs internet and ~68 MB of disk

**Ideas for next steps**
- A real driver mobile app with live GPS
- Real hospital capacity feeds and acknowledgements
- Authentication for the Control Room
- Live-traffic-aware ETA in the Python service
- Multi-city graphs and a production deployment guide
- Ambulance-image detection (the supplied Roboflow dataset is suited to a separate CV model, not to fleet data)

---

## 18. Documentation index

| Document | What's inside |
|---|---|
| [`START_HERE.md`](START_HERE.md) | Short run guide |
| [`CONTRACT.md`](CONTRACT.md) | Python routing / recommendation request-response contract |
| [`backend/docs/API_CONTRACT.md`](backend/docs/API_CONTRACT.md) | REST API reference |
| [`backend/docs/EVENTS.md`](backend/docs/EVENTS.md) | Socket.IO events and rooms |
| [`backend/docs/DATA_MODEL.md`](backend/docs/DATA_MODEL.md) | Database schema |
| [`backend/docs/ROUTING.md`](backend/docs/ROUTING.md) | Routing providers, Dijkstra vs A* |
| [`backend/docs/DISPATCH.md`](backend/docs/DISPATCH.md) | Dispatch engine and concurrency |
| [`backend/docs/TELEPHONY.md`](backend/docs/TELEPHONY.md) | Simulated telephony and IVR |
| [`docs/`](docs) | Audit, decisions, progress, proposed extensions |
| [`AGENTS.md`](AGENTS.md) | Engineering rules for contributors and AI assistants |

---

## 19. Contributing

1. Branch from **`integration`** (never commit straight to `main`).
2. Keep changes small, one concern per commit, using conventional messages (`feat:`, `fix:`, `docs:`, `test:`).
3. Run `npm run typecheck:all`, `npm run build`, `npm run test:frontend`, `npm --prefix backend test` and `python -m pytest` before opening a pull request.
4. Never run `db:reset` against a database you care about.
5. Open a PR into `integration`; CI must pass.

---

## 20. Team & acknowledgements

Built by students of the **Department of Computer Science & Engineering (AIML), Global Academy of Technology**.

- Hospital recommendation, A* / Dijkstra routing and ETA — Python service, hospital routing UI, pre-alerts
- AI call intake, Control Room, dispatch engine, telephony simulation, realtime backend — team-mate's integrated app

Map data © OpenStreetMap contributors · Satellite imagery © Esri, Maxar, Earthstar Geographics · Optional traffic © TomTom / Google.

*Academic prototype — for educational and demonstration use only.*
