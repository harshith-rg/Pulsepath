# AidFlow update — 10 December 2026

## Alert acknowledgement
- Alert IDs acknowledged from the View Details action are persisted in browser storage.
- Repeated backend polling no longer re-adds an acknowledged case to the unread badge.
- Acknowledgement changes are synchronized across tabs and legacy locally acknowledged case records are recognized.

## Driver requests and assignment consistency
- Each new dispatch round sends requests to up to six nearest eligible ambulances with one shared 20-second expiry.
- In demo mode, the first ranked (nearest by the dispatch engine's route ETA) ambulance is the designated assignee and accepts through the regular persisted acceptance path.
- Acceptance updates the case's assigned ambulance and atomically cancels the other pending offers.
- Driver Response shows the nearby request list, shared countdown, sent/accepted timestamps, vehicle and driver details, and terminated requests.
- The user tracking page and Control Room live tracking wait for the backend-confirmed ambulance and calculate the route from that exact vehicle, instead of independently selecting a different local demo ambulance.

## Traffic map
- Esri satellite maps always attach the estimated green/yellow/red road overlay, even when a TomTom key exists, avoiding silent blank overlays from failed traffic tile requests.
- Road lines use stronger contrast and widths on satellite imagery, and the overlay retries its initial load after Leaflet completes layout.
- Legend labels: green = No traffic; yellow = Slight traffic; red = Heavy traffic. The estimated road overlay is a demo model, not live measurement.

## Control room toast
- Removed the bottom Sound On/Off control while retaining the configured alert sound behaviour.

## Verification
- Dependency installation did not finish in this environment, so a complete TypeScript build and browser end-to-end test could not be run here.
