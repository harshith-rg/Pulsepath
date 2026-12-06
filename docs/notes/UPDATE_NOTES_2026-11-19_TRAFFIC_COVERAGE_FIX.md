# 2026-11-19 — Traffic lines across all three satellite maps

## Issue fixed
The green/yellow/red road overlay could appear on only a small subset of roads because:
- At city-level zoom, the loader requested only major roads (and excluded secondary/local streets).
- All three satellite maps shared one road loader, but each map replaced the shared pending queue. The map refreshing last could starve the other maps of their road tiles.

## Changes
- Zoom 10–11 now requests major + secondary/tertiary roads.
- Zoom 12+ requests major, secondary/tertiary, and local/residential roads.
- Local-road tiles are now 0.04 degrees instead of 0.015 degrees, reducing excessive small requests while expanding coverage.
- Shared loader requests are merged and de-duplicated rather than replacing one another, so all three maps can load their own visible road geometry.
- Updated road-tile tests for the expanded zoom coverage.

## Notes
Traffic colours remain estimated demo traffic based on OpenStreetMap road geometry and AidFlow's existing traffic model. They are not measured live speeds. The overlay still requires internet access to retrieve road geometry the first time an area is viewed.
