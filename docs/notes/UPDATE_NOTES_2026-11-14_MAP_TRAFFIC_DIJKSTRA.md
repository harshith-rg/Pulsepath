# Update 14 Nov 2026 - Bengaluru map, live traffic, Dijkstra dispatch routes

## 1. Control Room map is Bengaluru-only
- `src/data/bengaluru.ts` filters the national directory (10,843 records) to the ~615 hospitals in Bengaluru Urban/Rural.
- The map is locked to the Bengaluru region (min zoom 10, bounds enforced) and shows hospitals as **red hospital pins**.
- Hospitals page and the "Hospital Directory" metric now use the same Bengaluru list.

## 2. Bed / ICU numbers reduced
- `hospitalCapacity()` in `src/data/bengaluru.ts`: beds 12-60, ICU 2-8, ventilators 1..ICU per hospital.
  Corrupt directory values (e.g. 9,686,825,522 beds) are ignored. All figures are labelled demo/simulated.

## 3. Dijkstra shortest + fastest path (`src/services/`)
- `dijkstra.ts` - binary-heap Dijkstra on a compact road graph.
- `roadGraph.ts` - downloads the drivable OpenStreetMap roads around the ambulance and emergency (Overpass API), builds the graph, snaps both points to the nearest connected road.
- `dispatchRouting.ts` - runs Dijkstra twice: **shortest** (cost = metres) and **fastest** (cost = travel time with traffic).
- Shown in: Control Room map (each assigned ambulance), the assign-ambulance modal (route preview for any unit), the incident dossier, and Live Tracking.
- Blue route = fastest; purple dashed = shortest (only if different). Blue dot = start, blue pin = destination; red/orange route sections = heavy traffic.
- The simulated ambulance movement now drives along the Dijkstra route instead of a straight line.

## 4. Live traffic on the satellite map (`src/components/LiveTrafficMap.tsx`)
| Key in `.env` | Result |
|---|---|
| `VITE_GOOGLE_MAPS_API_KEY` | Google Maps satellite (hybrid) + **Google live traffic layer** (green/orange/red) |
| `VITE_TOMTOM_API_KEY` | Esri satellite + **TomTom live traffic tiles** |
| none | Esri satellite + **estimated** time-of-day traffic (clearly labelled) |

Google Maps needs the "Maps JavaScript API" enabled on a billing-enabled Google Cloud project. Without a key no website can show real Google traffic.
Dijkstra edge weights always use the built-in traffic model (provider traffic is an image layer in the browser, not queryable data), so the route avoids modelled hot-spots; the map itself shows live traffic when a key is set.

## Needs internet
Road data comes from OpenStreetMap's Overpass API at runtime. If it is unreachable the panel says so and falls back to a straight line.


## Follow-up fixes for PreAlert build
- Control Room starts at zoom 13 so the estimated road overlay is visible without requiring a manual zoom-in.
- The no-key modelled traffic profile keeps spatially differentiated green/yellow/red road segments visible during off-peak demo hours. It remains labelled as estimated, not live.
- The traffic legend now describes the requested three congestion bands: green (no/low), yellow (moderate), red (heavy).
- Real-time TomTom/Google tiles still require the user to configure their own provider key in the root `.env`; private keys are not bundled into the ZIP.
