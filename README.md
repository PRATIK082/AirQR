# AirQR — Take Any File Anywhere. Leave Zero Trace.

> **Every download today leaves a trail** — ISP logs, Wi-Fi records, cloud audits, USB fingerprints, email attachments.
> AirQR moves files as **light on a screen**. No packets, no network, no logs — nothing to intercept, trace, or subpoena.

![Animated demo](docs/demo/demo.gif)

## Why AirQR exists
- 📵 **Zero-trace transfer** — screen → camera. No internet, Wi-Fi, Bluetooth, USB data, cloud, account, pairing, or server. There is simply nothing on any network to record.
- 🔒 **Secure data, physically contained** — files never traverse a cable or router you don't control. What the camera can't see, nobody can copy.
- 🕵️ **No forensic footprint on the PC** — no browser history of a download, no USB insertion event, no cloud sync log. The sender just displays QRs or an optical frame.
- ✈️ **Works where networks don't (or must not)** — airplanes, vaults, labs, field sites, locked-down offices. If you can see the screen, you can receive.
- 📱 **Non-technical friendly** — open the web page or native app, tap Start, point at the screen. Files land in Downloads by themselves.
- 🛡️ **Still verifiable** — CRC32 per chunk/frame + SHA-256 per file, AES-256-GCM + Argon2id optional encryption, Reed-Solomon FEC on QR mode, CRC-checked optical frames.

Transfer files between PC and phone (or PC↔PC) using animated QR codes — or the denser **Optical (screen)** grid mode — on the sender's screen and the receiver's camera.

## Features
- Fully offline binary protocol (chunked, CRC32 + SHA-256)
- **Optical grid mode (OTF1 / OptiTransfer)** — 96×64 cell frames, finder-pattern tracking, missing-chunk resend rounds, IndexedDB resume, Web Crypto SHA-256
- Compression (Zstd, skips already-compressed media)
- AES-256-GCM + Argon2id encryption
- Reed-Solomon FEC + selective retransmission (QR mode)
- Folder structure preservation
- PC CLI + Web PWA (QR receive, optical receive, send) + native Android/iOS apps
- Broadcast mode for laptop→mobile (no ACK)
- Installable offline PWA with service worker and single-file offline receiver

## Install
```bash
pip install .
# or: pip install -e .
```

## Quick Start
```bash
# Receiver (PC)
airqr receive --dest ./downloads

# Sender (PC)
airqr send ./my_folder

# Laptop → Mobile (no ACK, uncompressed web-compatible)
airqr send ./folder --web --broadcast

# Optical grid transfer (one file, timed rounds + resend prompt)
airqr send ./photo.jpg --optical --frame-interval 1.2
```

## Mobile (PWA)
Hosted: **<https://pratik082.github.io/AirQR/>** — open in Chrome/Safari and allow camera.

Or serve locally on your LAN:
```bash
python framework/run.py          # http://<PC-IP>:8765/index.html
python framework/run.py --https  # https://<PC-IP>:8766/index.html (self-signed cert)
```
Open on phone → **Add to Home screen**. Use **Receive (QR)**, **Optical (screen)**, or **Send** tabs.

### Optical receiver steps
1. On PC: `airqr send ./file --optical` and press ENTER to show the first frame.
2. On phone: open the **Optical (screen)** tab (or GitHub Pages), tap **Start camera**.
3. Tap the four cyan-frame corners in order (top-left, top-right, bottom-right, bottom-left).
4. Keep the screen in view; the receiver tracks small movements and confirms two matching CRC-valid reads.
5. If chunks are missing after END, copy the missing list into the PC prompt and run a resend round; press ENTER on a blank prompt to finish.

## Native mobile apps
- **Android**: `mobile/android/` — Kotlin + Compose, CameraX + ML Kit receiver, ZXing QR sender, tunable chunk/frame/QR parameters. Debug APK built by `.github/workflows/android-apk.yml`; local build: `gradle -p mobile/android assembleDebug`.
- **iOS**: `mobile/ios/` — Swift + SwiftUI sources (open in Xcode).

## Demo
![Sender](docs/demo/sender.png) ![Receiver](docs/demo/receiver.png)

## Docs
- [Usage](docs/usage.md) · [Protocol](docs/protocol.md) · [Architecture](docs/architecture.md) · [Mobile Guide](docs/mobile.md) · [Troubleshooting](docs/troubleshooting.md) · [Install](docs/install.md) · [Testing](docs/TESTING.md) · [Play Store](docs/PLAY_STORE.md) · [Privacy](docs/privacy.md) · [Competitive Research](docs/competitive_research.md) · [Changelog](CHANGELOG.md)

## Requirements
Python 3.10+, optional webcam. See [install.md](docs/install.md). Status: v1.1.0 (Python CLI + web PWA + native Android/iOS apps + optical grid mode).
