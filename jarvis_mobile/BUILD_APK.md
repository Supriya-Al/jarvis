# JARVIS Mobile — APK & emulator

## APK ready (install on any Android phone)

File location:

```
jarvis_mobile\build\app\outputs\flutter-apk\app-release.apk
```

Full path:

```
C:\Users\Magiz Creations02\Downloads\jarvis\jarvis_mobile\build\app\outputs\flutter-apk\app-release.apk
```

### Install on phone

1. Copy `app-release.apk` to the phone (USB, Google Drive, WhatsApp to yourself, etc.).
2. On the phone open the APK file.
3. If asked: **Settings → Allow install from unknown sources** for Files/Chrome.
4. Install → open **JARVIS**.
5. Allow **Microphone** and **Internet**.

Rebuild after code changes:

```powershell
cd jarvis_mobile
flutter build apk --release
```

Smaller debug APK (faster build, for testing only):

```powershell
flutter build apk --debug
```

Output: `build\app\outputs\flutter-apk\app-debug.apk`

---

## Run on emulator (see output in Android Studio)

### Option A — Terminal (easiest)

```powershell
cd jarvis_mobile
flutter emulators --launch Pixel_7
```

Wait until the emulator home screen appears (~1–2 min), then:

```powershell
flutter run
```

### Option B — Android Studio

1. **Device Manager** → start **Pixel 7** (or any AVD).
2. Top bar: **Select Device** → pick **Pixel 7 API …**.
3. Run config: **main.dart** → green **Run ▶**.

---

## Phone vs emulator

| Goal | What to do |
|------|------------|
| Test in Studio | Emulator + `flutter run` |
| Install on real phone | Copy **app-release.apk** (no emulator needed) |
| Both | Build APK once; emulator optional |

The app uses **https://jarvis-yzvc.onrender.com** — phone/emulator needs internet.
