# DocBeam

Lightweight, mobile-first direct Peer-to-Peer (P2P) file transfer and on-device PDF/DOCX optimizer built with React, Vite, Tailwind CSS, PeerJS, and Capacitor 8.

Files stream directly between devices over WebRTC DataChannels (`64 KB` chunks with backpressure control, ACKs, and auto-resume). No cloud storage, no custom backend, and no API keys required.

## Web Deployment (Vercel)

1. Import this repository into Vercel.
2. Framework preset: **Vite** (`npm run build`, output directory `dist`).
3. Deploy.

## Android APK (GitHub Actions)

Every push to `main` (or manual run via **Actions → Build DocBeam Android APK**) generates the Capacitor 8 Android project in CI and uploads `DocBeam-Android-APK` (`app-debug.apk`).

Inside the Android APK, open the **Send** tab and set **Receiver Web URL** once to your deployed Vercel URL so QR codes and share links point to your public web receiver.

## Local Development

```bash
npm install
npm run dev
npm run build
```