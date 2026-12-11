# AidFlow startup stability fix

## What changed
- Route pages are now loaded on demand instead of importing every User and Control Room page during initial startup.
- A visible loading screen is shown while the selected page bundle is loading.
- A React error boundary displays a recoverable error screen and a Reload Control Room button instead of leaving the application blank after a render/module-loading error.

## Run
From the project root:
1. `npm install`
2. `npm install --prefix backend`
3. Configure the root `.env` and `backend/.env` from their `.env.example` files.
4. `npm run dev`

Open the Control Room at `http://localhost:5173/control-room`.

The archive intentionally does not include `backend/.env` because it contains private local credentials. Keep your existing `backend/.env` and copy it into the extracted project folder if needed.
