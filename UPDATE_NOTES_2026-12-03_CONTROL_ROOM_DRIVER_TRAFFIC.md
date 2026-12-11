# AidFlow update — 2026-12-03

## Changes
1. Driver Response Management demo history now converts demo cases with no ambulance offer into accepted examples with stable pseudo-random ambulance/driver assignments. Four of the six displayed demo cases show a rejected first offer followed by an accepted reassigned ambulance (three additional reassignment examples compared with the previous one).
2. The Control Room satellite map no longer renders the blue Dijkstra route polylines or the related blue route legend items. Dispatch assignment and route calculation logic remain in place for operational workflows and other pages.
3. The satellite traffic overlay's green base-road network is more visible, with thicker green strokes and stronger opacity. Yellow and red congestion overlays remain layered above it.

## Important
The additional accepted/reassigned history rows are presentation-only examples for demo-flagged records. They do not modify PostgreSQL records or actual driver decisions. Live dispatch records continue to come from the backend.
