# DocBeam

Lightweight, mobile-first direct Peer-to-Peer (P2P) multi-file transfer built with React, Vite, Tailwind CSS, PeerJS, and Capacitor 8.

- **100% intact (bit-for-bit lossless):** Never modifies or re-encodes files. Automatically applies lossless `fflate` zlib packing when the first 64 KB probe shrinks below 90%, otherwise streams raw bytes.
- **Streaming SHA-256 verification:** Incremental `js-sha256` hashing on every raw 64 KB chunk — RAM-safe for multi-GB files.
- **Disk-friendly streaming:** Streams to `Directory.Documents` (fallback `Directory.Cache`) in ~1 MB batches on Capacitor Android, Origin Private File System (OPFS) or desktop `showSaveFilePicker` on web, with a Blob fallback.
- **Multi-file queue & instant cancel:** Send/receive multiple files sequentially with immediate `Cancel Sending` / `Cancel Receiving` controls that abort both peers cleanly.
- **Built-in QR scanner:** Inline camera scanner powered by `jsQR` (with `android.permission.CAMERA` injected automatically in CI).

## Web Deployment (Vercel)

Import this repository on Vercel with the **Vite** preset (`npm run build`, output directory `dist`).

## Android APK (GitHub Actions)

Every push to `main` (or manual run via **Actions → Build DocBeam Android APK**) generates the Capacitor 8 Android project in CI, adds `CAMERA` permission, and uploads `DocBeam-Android-APK` (`app-debug.apk`).

Inside the Android APK, tap the gear icon in the header to set **Receiver Web URL** to your deployed Vercel URL.

## Local Development

```bash
npm install
npm run dev
npm run build
```