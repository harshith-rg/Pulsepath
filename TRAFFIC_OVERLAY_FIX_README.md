# Bengaluru traffic on the satellite maps

Control Room, Live Tracking, Ambulance Dispatch (and the AI-call map) all use **one**
renderer and **one** model:

| Piece | File |
|---|---|
| Colours, hotspots, segment scoring (fixed seed) | `src/services/trafficModel.ts` |
| Road geometry loader (Overpass tiles, cache, retry) | `src/services/roadTiles.ts` |
| Road -> ~240 m sections, classification | `src/services/trafficGeometry.ts` |
| Leaflet overlay (casing + green/yellow/red polylines) | `src/components/map/trafficOverlay.ts` |
| Legend / status UI shared by every map | `src/components/map/TrafficLegend.tsx` |

## Root cause of the missing roads
The old overlay asked Overpass for **the whole visible map in one request** (every road
class at once), cached it under the exact viewport (so it never matched again), had no
throttling (it competed with the road-graph requests on the same free servers), and treated
Overpass's "HTTP 200 + timed-out remark" as "no roads". Any failure showed only as tiny
grey text next to a **Traffic: ON** button. The colours/legend also did not match
(4 levels, different hex values).

## What it does now
* Roads: OpenStreetMap geometry, loaded in small tiles by zoom (major roads at low zoom,
  + secondary/tertiary at zoom 13+, + residential at zoom 15+). Max 2 requests in flight,
  450 ms spacing, POST, 3 attempts across 4 mirrors with back-off and cool-downs, memory +
  IndexedDB cache (7 days), failed tiles are not re-hammered and retry by themselves every 30 s.
* Colours: GREEN `#00C853`, YELLOW `#FFC107`, RED `#F44336` - the same constants feed the
  lines, the legend and the route colours.
* Model: road class x distance to named hotspots/corridors x time of day (30-minute buckets)
  x fixed-seed per-segment variation. Red cores: Silk Board, KR Puram, Marathahalli Bridge,
  Hebbal Flyover, Electronic City approaches. Yellow zones: Bellandur, Outer Ring Road,
  Whitefield, Mahadevapura, Marathahalli connecting roads, Koramangala, Indiranagar, MG Road,
  BTM Layout. Residential lanes never go red.
* Honest UI: the toggle reads `LOADING…`, `UNAVAILABLE` (with a *Retry now* button), `PARTIAL`,
  or `ON` only once roads are drawn. Legend shows the number of sections of each colour
  currently drawn. Everything is labelled **ESTIMATED demo traffic, not live data**.
* Layers: traffic pane z-index 450 (below routes 460 and all markers 600+). The Dijkstra route
  is blue with a white casing (the AI-call map's yellow route line was changed to blue).

## Configuration (optional)
* `VITE_OVERPASS_URLS` - comma separated Overpass endpoints (e.g. your own mirror).
* `VITE_GOOGLE_MAPS_API_KEY` / `VITE_TOMTOM_API_KEY` - unchanged: real live traffic, drawn by the provider
  (its own palette; the page then says "live").

## Commands
```
npm run typecheck          # frontend + backend
npm run test:frontend      # 26 tests: model, hotspots, tile loader, retry, geometry
npm run calibrate:traffic  # prints the green/yellow/red split on synthetic samples
npm run build
```

## Limits (please read)
* The traffic is a **demonstration model**, not measured speeds. Hotspot coordinates are
  approximate.
* Road geometry needs internet access to an Overpass server on first view of an area.
  If it is blocked you will see the UNAVAILABLE state, not a fake "ON".
* The colour split depends on the roads in view. In the default Control Room view the model
  gives roughly 73 % green / 23 % yellow / 4 % red on synthetic arterial samples; zoomed onto
  a hotspot it is much redder, zoomed onto residential areas almost all green.
