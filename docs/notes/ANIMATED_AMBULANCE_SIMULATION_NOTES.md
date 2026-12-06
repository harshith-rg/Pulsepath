# AidFlow animated ambulance simulation update

## Implemented

- Removed the Control Room's straight-line dotted route fallback. A route is drawn only after road geometry is available.
- Reused the existing Dijkstra road graph and the existing Google Routes / TomTom traffic-aware route provider.
- Automatically assigns the nearest available ambulance as soon as its route is ready.
- Start Simulation on the dispatch satellite map animates the ambulance from its synthetic depot position to the patient, then the same ambulance to the recommended hospital. Reset returns it to the starting point.
- Kept one stable ambulance marker ID across both legs and update its GPS position on a 100 ms simulation tick.
- Added heading-based marker rotation, automatic map following, ETA updates, route progress colouring, and Start / Reset Simulation controls.
- Added patient-arrival and hospital-handover timeline stages and a completed-journey distance/time summary.
- The simulation no longer starts from an old emergency-created timestamp; users can replay it from the beginning with Start Simulation.

## Routing and map configuration

- The map uses the existing `LiveTrafficMap` component with `mapType="hybrid"` (satellite imagery with labels).
- Configure `VITE_GOOGLE_MAPS_API_KEY` with the Maps JavaScript API and Routes API enabled to use Google satellite maps, Google traffic, and Google road geometry.
- The existing TomTom routing integration is used when configured and Google Routes is unavailable.
- The existing OpenStreetMap Dijkstra graph is the road-geometry fallback. If road geometry cannot be computed, the dispatch simulation does not draw a misleading straight-line route.

## Local validation

The changed TypeScript/TSX sources were syntax-transpiled successfully. A full `npm run build` could not be completed in the editing environment because this uploaded project did not have its npm dependencies installed (`vite`, `react`, `leaflet`, backend packages, and their type definitions were unavailable). After extracting this project, run `npm install` and then `npm run build` to perform the full project typecheck and production build.
