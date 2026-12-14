# Installation Guide

## Desktop (Python package)

### Install from source (Windows / Linux / macOS)
1. Install Python 3.10+.
2. Clone the repo:
   ```
   git clone https://github.com/PRATIK082/AirQR.git
   cd AirQR
   ```
3. Install the package:
   ```
   pip install .
   ```
   (or editable: `pip install -e .`)
4. Run:
   ```
   airqr send ./my_folder
   airqr receive --dest ./downloads
   airqr send ./file.bin --optical
   ```

### Run without installing
- Windows: `py airqr_cli.py send ./my_folder` or `airqr.bat send ./my_folder`
- macOS/Linux: `python3 airqr_cli.py send ./my_folder`
- Direct: `python main.py send ./my_folder`

## Web PWA / Mobile web

Hosted HTTPS page (camera-ready): **<https://pratik082.github.io/AirQR/>**

Local LAN server:
1. Start framework: `python framework/run.py` (HTTP 8765) or `--https` (HTTPS 8766,
   self-signed cert generated with `cryptography`).
2. On phone, open the shown URL in Chrome/Safari.
3. Tap **Add to Home screen** to install the PWA; after first load it works offline.
4. Tabs:
   - **Receive (QR)** — scans standard AQ QR codes from `airqr send --web --broadcast`.
   - **Optical (screen)** — receives OTF1 96×64 optical-grid frames from `airqr send <file> --optical`.
   - **Send** — pick files and display QR frames to a PC or native receiver.
5. Web QR mode uses uncompressed transfers; PC sender should use `--web` for compatibility.

### Single-file offline QR receiver
For zero-radio/offline phone use, regenerate the single-file page:
```
python tools/build_offline_receiver.py
```
Copy `web/receive-offline.html` to the phone and open it in Chrome; no network requests needed.

## Native mobile apps

- **Android** (`mobile/android/`): Kotlin + Jetpack Compose app with CameraX/ML Kit QR receiver
  and ZXing QR sender. Build with Android Studio or Gradle 8.7 / JDK 17+:
  ```
  gradle -p mobile/android assembleDebug
  ```
  APK output: `mobile/android/app/build/outputs/apk/debug/app-debug.apk` (also built by CI
  workflow `.github/workflows/android-apk.yml` as artifact `AirQR-android-apk`).
- **iOS** (`mobile/ios/`): Swift + SwiftUI sources; open in Xcode and run on device.

## GitHub Pages
`.github/workflows/pages.yml` deploys `web/` to GitHub Pages on pushes to `main` (or manual
dispatch). Repository Pages source is set to GitHub Actions; site URL:
<https://pratik082.github.io/AirQR/>.
