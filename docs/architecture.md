# AirQR Architecture

## Overview

AirQR is a zero-trace screen→camera file transfer system with four surfaces sharing core logic:

- **Python CLI/core** (`main.py`, `sender.py`, `receiver.py`, `core/`, `qr_utils.py`)
- **Web PWA** (`web/`) — QR receive, optical-grid receive, QR send
- **Android native** (`mobile/android/`) — Kotlin + Jetpack Compose, CameraX + ML Kit receiver,
  ZXing QR sender
- **iOS native** (`mobile/ios/`) — Swift + SwiftUI receiver/sender

`framework/run.py` serves the shared `web/` directory locally (HTTP 8765 or `--https` 8766)
without duplicating assets. GitHub Pages publishes `web/` from the `pages.yml` workflow.

## Core modules

| Module | Responsibility |
|---|---|
| `core/protocol.py` | 30-byte little-endian AQ packet, CRC32, base64 QR conversion, ACK/NAK payloads |
| `core/manifest.py` | Binary manifest build/parse with path, size, SHA-256, MIME, mtime, FEC/encryption flags |
| `core/chunker.py` | Split data into chunks; reassemble; find missing indices |
| `core/compression.py` | Optional Zstandard compression with skip rules for media |
| `core/crypto.py` | Argon2id key derivation + AES-256-GCM encrypt/decrypt with deterministic nonces |
| `core/integrity.py` | CRC32 and streaming SHA-256 helpers |
| `core/recovery.py` | Reed-Solomon parity generation and erasure recovery |
| `core/adaptive.py` | Adaptive chunk size and QR error-correction selection |
| `core/optical.py` | OTF1 96×64 optical-grid frame codec, finder patterns, metadata, round planning, source prep |
| `qr_utils.py` | Lazy-loaded OpenCV/NumPy helpers: `QRDisplay`, `QRScanner`, `OpticalDisplay` |

Heavy optional dependencies (OpenCV, NumPy, qrcode, zstandard, cryptography, argon2, reedsolo)
are imported lazily where possible so help/web-only paths stay lightweight.

## Sender

- `send_transfer(...)` (`sender.py`): collects files, optionally compresses, chunks, optionally
  encrypts, builds manifest once, and:
  - **image/ascii ACK mode**: displays QR packets and reads ACK/NAK from the receiver's screen
    using `QRScanner`; retries with `core.protocol.make_ack`/`parse_ack` and FEC recovery rounds.
  - **broadcast/web mode** (`--web --broadcast`): loops manifest/data/done QR frames at a fixed
    interval without ACKs or compression/encryption/FEC (default).
- `send_optical(...)`: displays OTF1 grid frames (`OpticalDisplay`) for one file: hashes source,
  transmits initial round (META, DATA 1..N, END), waits for operator input, supports resend
  rounds (`all`, ranges, `check`/`end`/`meta`) up to round-id limit, then sends FINISH.
- `main.py` CLI dispatches `send` (with `--optical`, `--web`, `--broadcast`, tuning flags) and
  `receive`. `airqr_cli.py`, `airqr/__main__.py`, `airqr.bat` are thin entrypoints.

## Receiver

- `receive_transfer(...)` (`receiver.py`): scans QR frames via `QRScanner`, reassembles manifest
  chunks, decrypts with optional passphrase, stores chunks, handles FEC recovery/missing NAK
  rounds, verifies SHA-256, and writes files under the destination using `safe_output_path()`
  (rejects path traversal). Compressed data is decompressed when flagged, truncated to original
  size, and timestamps restored.
- Removed legacy JSON/MD5 `protocol.py`, unused `state.py`, duplicate `qr/` package, and
  `framework/mobile/` duplicate assets during core cleanup.

## Web PWA (`web/`)

- `index.html`: three tabs — **Receive (QR)**, **Optical (screen)**, **Send**.
- `common.js`: shared table-based CRC32, base64 decoding, hex encoding.
- `receiver.js`: CameraX-style browser camera loop (BarcodeDetector with jsQR fallback), single
  clean QR handler, SHA-256 verification via Web Crypto, clean stop/track release.
- `optical.js`: OTF1 receiver ported from OptiTransfer — manual 4-corner calibration, homography
  solve, finder-pattern tracking, 5-sample cell decode + Otsu threshold, stable-read check,
  IndexedDB chunk persistence (in-memory fallback), missing-range list, Web Crypto SHA-256
  verification, sanitized filenames, and share/download support.
- `sender.js`: web QR sender with live chunk/frame/QR-size controls, SHA-256 hashing, manifest
  and packet looping; tab manager stops inactive cameras and sending.
- `app.js` registers `sw.js`; `sw.js` precaches all assets with cache `airqr-web-v2`, activate
  cleanup, clients.claim, and cache-first/network-fallback fetch handling.
- `tools/build_offline_receiver.py` inlines `common.js`, `jsQR.js`, and `receiver.js` into
  single-file `web/receive-offline.html`.

## Mobile native

- **Android** (`mobile/android/`): Kotlin 1.9.24 + AGP 8.5.0, Compose (classic composeOptions
  compiler 1.5.14), CameraX + ML Kit barcode scanning receiver with MediaStore save, and a
  native sender using OpenDocument picker, MessageDigest SHA-256, ZXing QR generation, and
  background frame loop. CI `.github/workflows/android-apk.yml` builds debug APK.
- **iOS** (`mobile/ios/`): SwiftUI app sources using AVFoundation/Vision.

## Transport modes summary

| Mode | Transport | ACK | Compression/Encryption | Receivers |
|---|---|---|---|---|
| Standard QR | base64 AQ QR | Yes (PC↔PC) | Optional | CLI, native apps |
| Web/broadcast QR | base64 AQ QR | No | Disabled | Web QR tab, web offline page, native |
| Optical grid OTF1 | 96×64 cell grid | Manual resend rounds | None | Web Optical tab + `--optical` sender |
