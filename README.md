# Earlybird

Catch new jobs within minutes, apply with an honest tailored resume, and track everything.
Chrome extension (MV3 side panel) + web dashboard, built on Firebase with **hybrid AI**
(Gemini Nano on-device first, cloud Gemini fallback).

> Full architecture write-up lands in step 6. This file currently covers setup.

## Setup

1. **Firebase project**: create one, add a **Web app**, enable **Google** sign-in (Authentication), create **Firestore** (production mode), and enable **AI Logic** (Gemini Developer API):
   `npx -y firebase-tools@latest init ailogic`
2. `cp app/.env.example app/.env.local` and fill in the web app config.
3. `npm install`
4. **App Check**: register the web app with **reCAPTCHA Enterprise** (dashboard). For the extension and local dev, open DevTools after first load, copy the printed *App Check debug token*, and register it under *App Check → Apps → Manage debug tokens*. Optionally pin it in `VITE_APPCHECK_DEBUG_TOKEN`.
5. **Extension OAuth**: `npm run build:ext`, load `app/dist-ext` at `chrome://extensions` (Developer mode → Load unpacked), copy the extension ID, then in Google Cloud console → Credentials create an **OAuth client ID** of type *Chrome Extension* with that ID. Put it in `VITE_EXTENSION_OAUTH_CLIENT_ID` and rebuild.
6. **On-device AI**: Chrome 139+, enable `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, restart, then click *Download Gemini Nano* in the app's Settings tab.

### Run
- Web dashboard: `npm -w app run dev` → http://localhost:5173
- Extension: `npm run build:ext` → reload in `chrome://extensions`
- Deploy: `npx firebase-tools deploy --only hosting,firestore:rules,remoteconfig`

## License
Apache 2.0
