# JARVIS Mobile (Flutter)

Android app for **J.A.R.V.I.S.** — uses the **same Render backend** as the web app.

## Features (v1)

- Full JARVIS UI in **WebView** (`https://jarvis-yzvc.onrender.com`)
- **Voice mic** → local commands or RFQ/chat via API
- **Open apps**: say *"open gallery"*, *"open whatsapp"*, *"open chrome"*, etc.
- RFQ: say *"water bottles 100 budget 50 dollars"* → calls `/api/jarvis/chat` and polls job

## Open in Android Studio

1. **File → Open** → select folder `jarvis_mobile` (this folder).
2. Wait for Gradle sync.
3. Connect phone (USB debugging) or start an emulator.
4. Run ▶ or terminal:

```bash
cd jarvis_mobile
flutter pub get
flutter run
```

## Local JARVIS server (optional)

If `JARVIS` runs on your PC at port 3000:

- **Emulator:** `flutter run --dart-define=JARVIS_URL=http://10.0.2.2:3000`
- **Physical phone (same Wi‑Fi):** use your PC IP, e.g. `http://192.168.1.5:3000`

## Voice examples

| Say | Action |
|-----|--------|
| Open gallery | Google Photos |
| Open whatsapp | WhatsApp |
| Open chrome | Chrome |
| Open settings | Settings |
| Water bottles 100 budget 50 dollars | RFQ on Render |

## Phase 2 (not in v1)

- Foreground service (true background like screen recorder)
- "Hey JARVIS" wake word
- WhatsApp auto-open queue from native side

## Project layout

```
jarvis_mobile/
  lib/main.dart          — UI + mic + WebView
  lib/config.dart        — Render URL
  lib/services/
    jarvis_api.dart      — chat + RFQ job poll
    app_launcher.dart    — Android intents
```

Backend stays in `../JARVIS/` on Render — no server rewrite.
