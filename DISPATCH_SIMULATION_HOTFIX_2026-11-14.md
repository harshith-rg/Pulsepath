# Dispatch simulation hotfix — 14 Nov 2026

- Dispatch request/contacting/assignment timeline now advances automatically; it no longer waits for the movement simulation button to be pressed.
- The nearest available demo ambulance is selected immediately, with Dijkstra used to refine the choice when the road graph responds quickly.
- Overpass/Dijkstra delays are bounded. If the graph route is unavailable or slow, the map requests a real road polyline from the OSRM public routing service rather than leaving the assignment spinner stuck.
- The same road-route fallback is used for the hospital leg.
- Start Simulation begins movement immediately after the assigned stage; Reset returns the ambulance to its depot while preserving the automatically completed request/assignment stages.
- Both Live Tracking and Ambulance Dispatch use the shared `useDispatchSimulation` hook, so both buttons use the same repaired simulation logic.

The ambulance positions are synthetic demo data. OSRM fallback requires internet access. Full dependency-backed production build was not run in this environment.
