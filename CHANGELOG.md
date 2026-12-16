# Changelog

All notable changes to AirQR are documented in this file.

## [Unreleased] — 2026-12-15

### Added
- Beta distribution package prepared as `airqr` `1.1.0b1` (wheel + source archive) for global `pip install` testing.
- Android Play Store release prep: adaptive + monochrome + legacy launcher icons for all densities, 512x512 Play icon, 1024x500 feature graphic, versionCode 2 / versionName 1.1.0, signed release AAB, and an upload-keystore workflow kept out of Git.
- Run/test matrix (`docs/TESTING.md`), Play Console checklist (`docs/PLAY_STORE.md`), and a self-contained web privacy policy (`web/privacy.html`).
- **Optical grid transfer mode (OTF1 / OptiTransfer protocol)** for screen-to-camera transfers:
  - Pure-Python protocol codec in `core/optical.py` (96×64 optical grid, 750-byte frames,
    36-byte big-endian header, CRC32 per frame, META/DATA/END/FINISH frame types, asymmetric
    corner finder patterns, sequential transfer rounds, resend selection).
  - `OpticalDisplay` renderer in `qr_utils.py` (OpenCV window and ASCII modes) and
    `airqr send <file> --optical` CLI mode with timed rounds, resend prompts, and finish frame.
  - Mobile web receiver in `web/optical.js` and the new **Optical** tab in `web/index.html`:
    manual four-corner calibration, automatic finder-pattern tracking, Otsu threshold decoding,
    two-read stability check, IndexedDB persistence with in-memory fallback, missing-chunk range
    list, SHA-256 verification via Web Crypto, safe filenames, and save/share support.
  - Unit tests for optical framing, metadata, sequence parsing, source preparation, round plans,
    and receiver path safety (`tests/test_optical.py`).
- **Native Android sender** in `mobile/android`: file picker, streaming SHA-256, manifest and
  QR frame generation via ZXing, and tunable chunk size/frame interval/QR size controls.
- **GitHub Pages workflow** (`.github/workflows/pages.yml`) to publish the web PWA from `web/`.
  Pages site configured at <https://pratik082.github.io/AirQR/>.
- Shared browser helpers in `web/common.js` (table-based CRC32, base64 decoding, hex encoding),
  used by the QR receiver, QR sender, and optical receiver.
- `CHANGELOG.md` and refreshed protocol/architecture/mobile documentation.

### Changed
- Android now targets and compiles against API 36 (Android 16), uses edge-to-edge safe insets, and ships 16 KB-page-aligned native libraries (CameraX 1.4.2, ML Kit 17.3.0).
- Web service worker cache bumped to v3 and includes the privacy policy page.
- Web receiver (`web/receiver.js`) rewritten as a single clean implementation: removed duplicate
  handler override/global state hacks, now stops camera tracks cleanly, verifies SHA-256 with
  Web Crypto, and reports compressed/encrypted transfers clearly.
- Web sender and UI extended to three tabs (Receive QR, Optical receive, Send) with automatic
  camera shutdown when switching tabs.
- Service worker (`web/sw.js`) cache bumped to `airqr-web-v2`, now precaching all app assets
  with activate cleanup and runtime caching.
- Offline single-file receiver builder (`tools/build_offline_receiver.py`) inlines the shared
  helper script and fixes invalid CSS percentages.
- `framework/run.py` now serves the shared `web/` directory instead of maintaining a duplicate
  copy under `framework/mobile/`.
- Android Gradle setup fixed (removed incompatible Compose compiler plugin, rebuilt Kotlin/Compose
  compatibility, fixed receiver Compose preview binding). Debug APK builds successfully.
- Lazy loading of heavy optional dependencies (OpenCV, NumPy, qrcode, cryptography, argon2,
  zstandard, reedsolo) preserved and extended to optical mode.
- Documentation rewritten to describe the compact binary protocol, optical grid protocol,
  current web PWA, and native apps.

### Removed
- Legacy prototype JSON/MD5 module `protocol.py` and unused `state.py`.
- Duplicate `qr/` package (superseded by `qr_utils.py` helpers).
- Duplicated `framework/mobile/` web assets.
- Dead code and duplicate logic in `sender.py`, `receiver.py`, `core/protocol.py`, and
  `pyproject.toml` packaging metadata.

### Fixed
- Use 0-based file IDs for data/parity packets so every receiver maps chunks to the correct manifest file (previously web/Android receivers stayed at 0 chunks).
- Resize QR windows to the rendered code and stop sending cleanly when the sender window is closed instead of reopening it.
- Optical sender now draws the cyan calibration frame expected by the web receiver and gives clear fallback guidance when normal ACK mode cannot open a PC webcam.
- Receiver output path traversal is now prevented by `safe_output_path()` real-path checks;
  files outside the destination directory are rejected.
- Sender ACK handling no longer has an unreachable `if False` branch or duplicate ACK parser;
  `QRScanner` is imported correctly for normal ACK-based transfers.
- Manifest is built once instead of twice in `sender.py`.
- ACK payload parsing in `core/protocol.py` is bounds-checked and simplified.
- Removed unimplemented `--resume` option from the receiver CLI.

## [1.0.0] — 2026-11-19

### Added
- Initial AirQR v1 implementation:
  - Compact 30-byte little-endian binary packet protocol (`core/protocol.py`) transmitted as
    base64 QR codes, with CRC32 payload integrity.
  - Binary manifest format (`core/manifest.py`) preserving relative paths, sizes, SHA-256
    hashes, MIME types, timestamps, chunk counts, compression, encryption, and FEC parity count.
  - Chunking, Zstandard compression with extension/MIME skip rules, AES-256-GCM encryption with
    Argon2id key derivation, Reed-Solomon erasure recovery, and adaptive chunk/FEC selection.
  - PC CLI (`airqr send`, `airqr receive`) with pip packaging, Windows launcher, and direct-run
    scripts for PC.
  - Web PWA (`web/`) with phone camera QR receiver (BarcodeDetector with jsQR fallback),
    web sender with live QR loop, sender controls for chunk size/frame interval/QR size/parity,
    and service-worker offline caching.
  - Broadcast mode (`--web --broadcast`) for ACK-free laptop-to-phone transfers.
  - Mobile web receiver and HTTPS local server mode (`framework/run.py --https`) for secure
    camera contexts on LAN.
  - Single-file offline receiver (`web/receive-offline.html`) generated by
    `tools/build_offline_receiver.py` for zero-radio phone use.
  - Native mobile apps: Android Kotlin/Jetpack Compose receiver using CameraX + ML Kit with
    MediaStore saves, Android sender UI scaffolding, iOS app sources, and CI workflow to build
    the Android debug APK.
  - Engineering and user documentation, competitive research, demo assets, usage/install/
    troubleshooting guides, and 14 core unit tests.

### Changed
- README shortened with detailed docs moved under `docs/`; product-launch hero and demo media
  kept on the front page.
- Heavy dependencies made lazy to avoid crashes in web/broadcast modes and reduce startup cost.

### Fixed
- Mobile camera startup: clear secure-context guidance, removed duplicate `getUserMedia`
  listener, added local HTTPS server option.
- Lazy Argon2 import crash for `--web --broadcast`.
- Android receiver progress indicator updates during scanning.

## Prototype and development history

- Initial repository setup, prototype screen-to-camera QR transfer, and product plan.
- First complete v1 core: binary packet/manifest protocol, compression, encryption, FEC, CLI,
  tests, web PWA, documentation, and demo media.
- Merge of PRs #1–#5: packaging, direct-run framework, broadcast mode, competitive research,
  jsQR fallback, and sender parameter controls.
- Native mobile app groundwork, single-file offline receiver, HTTPS LAN serving, Android
  receiver with ML Kit, CI APK build, and lazy dependency hardening.

[Unreleased]: https://github.com/PRATIK082/AirQR/compare/main...feat/optical-receiver-cleanup
