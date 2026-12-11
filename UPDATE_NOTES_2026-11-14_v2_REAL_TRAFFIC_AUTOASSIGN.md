# Update 14 Nov 2026 (v2) - real traffic routes, auto-assign, Live Tracking, Alerts

## What changed
1. **Auto-assign (Control Room)** - `src/services/autoDispatch.ts`
   New emergency (NEW / ACKNOWLEDGED, no ambulance) -> the 6 closest available units are shortlisted,
   ONE OpenStreetMap road graph covering them and the emergency is built, and Dijkstra (travel-time cost)
   ranks them. The fastest unit is assigned. Toggle "Auto-assign nearest ambulance" above the map.
   Falls back to straight-line distance if road data cannot be downloaded.
2. **Real-life traffic on routes** - `src/services/trafficRoute.ts`
   Google Routes API (needs `VITE_GOOGLE_MAPS_API_KEY` + "Routes API" enabled) or TomTom Routing API
   (`VITE_TOMTOM_API_KEY`). Gives the road route, ETA with traffic and per-segment congestion.
   Route = blue, slow traffic = YELLOW, extreme traffic = RED. Refreshed every 90-120 s.
   No key / provider error -> Dijkstra route with the modelled traffic profile (labelled "Estimated").
3. **Ambulance icon + ETA bubble** like Google Maps: new marker kinds `ambulance-route` and `eta`.
4. **Control Room map** now opens as a Google Maps *roadmap* with the Google live TrafficLayer
   (satellite is still one click away in the map-type control). Needs `VITE_GOOGLE_MAPS_API_KEY`.
5. **Live Tracking** - Leaflet satellite map replaced by the live-traffic map: blue ambulance -> emergency
   route, yellow/red traffic, ambulance icon, ETA bubble, incident pins.
6. **Alerts page** - the map was removed; the selected-emergency card and register remain.
7. Fixes: units from the 300-ambulance demo dataset can now actually be assigned (they were missing from
   the stored fleet); a backend refresh no longer wipes an ambulance assigned in the Control Room;
   `AssignedAmbulance` type has optional lat/lng (removed existing TypeScript errors).

## Setup
`.env` in the project root:
```
VITE_GOOGLE_MAPS_API_KEY=...   # Maps JavaScript API + Routes API, billing enabled
# or / and
VITE_TOMTOM_API_KEY=...        # free tier, routes + traffic
```
Restart `npm run dev` after editing `.env`.
