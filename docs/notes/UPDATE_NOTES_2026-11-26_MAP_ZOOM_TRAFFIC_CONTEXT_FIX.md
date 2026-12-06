# 2026-11-26 — Simulation zoom, traffic-line design, special-context selection

## 1. Map no longer zooms out on "Start Simulation"
- Cause: the map fitted the whole route, then the simulation re-centred it at zoom 14 on every tick.
- Now: before the simulation the map shows the full route. On **Start Simulation** it zooms in once (zoom 17,
  street level) and then only *follows* the ambulance. It never zooms back out; your own zoom is kept.
  Dragging the map pauses following for 5 s. **Reset Simulation** returns to the route overview.
- Files: `DispatchTrafficMap.tsx`, `map/leafletEngine.ts`, `map/googleEngine.ts`, `map/mapTypes.ts` (`follow` focus option).

## 2. Traffic lines + map design
- Smaller streets load from zoom 13 and are drawn thin and light (see v3 below).
  (major + secondary/tertiary) are used. `services/roadTiles.ts`.
- Red/yellow stretches are drawn bold with a dark casing (red also gets a soft glow). Green is only a thin, translucent
  hint on the biggest arterials. `map/trafficOverlay.ts`.
- Road sections are smoothed and merged into continuous runs (`connectTrafficSegments` in `services/trafficGeometry.ts`)
  so lines look connected instead of dashed; stray single-section blips are removed.
- Satellite imagery is dimmed/desaturated, the doubled Esri road-reference layer is removed, labels kept crisp, soft
  vignette + restyled zoom buttons. `map/mapStyle.css`, `map/leafletEngine.ts`.
- The estimated traffic model itself is unchanged (its calibration tests still pass).

## 3. "Fire" (and other options) not accepted on the AI call screen
- Cause (backend): the buttons "Burns / fire", "Pregnancy emergency" and "Other emergency" were mapped to
  mixed-case names and then compared with lower-cased options, so they never matched and the AI kept repeating the question.
- Now: `resolveSpecialContext()` in `backend/src/modules/aicall/slotFilling.ts` accepts button labels, numbers 1–11,
  "none", and keywords ("fire", "heart", "seizure"…). Unrecognised answers get a clear message instead of a silent repeat.
- Frontend: buttons use a real `sending` state (a ref never re-rendered them) and the type box stays visible so you can
  type "fire" too. `components/AICallScreen.tsx`.
- Tests updated/added (the old special-context test was stale).

## Restart needed
Restart the backend (`npm run dev`) so the call-flow fix is loaded.

## v3 — fuller road coverage
Residential/local streets are back from zoom 13, drawn thin with a faint green; busy stretches stay bold yellow/red.
Start Simulation frames emergency + ambulance + hospital once, with no further zooming.

## v4 — all three colours in every area
- Cause of the all-green map: the model only coloured roads near a few named hotspots; West Bengaluru had none.
- `services/trafficModel.ts`: added a fixed-seed "busy patch" field (congestionField, PATCH_START / PATCH_GAIN) so every area has
  green, yellow and red zones, shared by neighbouring roads (connected areas). Added approximate West Bengaluru zones
  (Nayandahalli, Yeshwanthpur, Kengeri, Nagarbhavi, Rajarajeshwari Nagar, Vijayanagar, Jnanabharathi).
- Result in the west: ~60% green / ~32% yellow / ~6% red over all roads; main roads ~45% / 37% / 19%.
- To show fewer/more yellow-red: lower/raise PATCH_START or PATCH_GAIN. Tests updated to the new mixed-colour behaviour.
- Colours are still an ESTIMATED demo model, not live traffic.
