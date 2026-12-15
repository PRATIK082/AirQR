# AirQR Mobile Guide

## Options

| Option | Speed | Install | Notes |
|---|---|---|---|
| Web PWA (`web/`) | ~1-5 fps QR | Add to Home screen, or GitHub Pages | 3 tabs: QR receive, Optical receive, Send; `jsQR` fallback |
| Optical grid in web PWA | ~750 bytes per stable frame | Same page, **Optical** tab | Dense 96×64 grid; manual 4-corner calibration + automatic tracking |
| Android native (`mobile/android`) | 10-30 fps (ML Kit) | Android Studio / APK | Real receiver + native QR sender; tunable params |
| iOS native (`mobile/ios`) | 10-30 fps (Vision) | Xcode / device | Tunable chunk/frame/QR UI |

Hosted PWA: <https://pratik082.github.io/AirQR/> (HTTPS is a secure context, so camera works directly).

## Sender params (all platforms)

- **Chunk size** bytes: 200-2000, default 800. Smaller = more reliable, more frames. `chunks = ceil(file_size / chunk_size)`.
- **Frame interval** ms: 500-3000, default 1200. Time each QR/grid frame stays on screen.
- **QR size** px: 180-480 (web), display scale (native).
- **Parity/FEC**: 0-4. Web fixed 0; native + desktop support FEC recovery.
- **Manifest chunk**: desktop `--manifest-chunk` (default 800).

Live preview shows: per-file bytes → chunks, total frames (data + manifest + done), est. loop time.

## Desktop CLI equivalents

```bash
airqr send ./folder --chunk-size 800 --parity 2 --frame-interval 1.2 --manifest-chunk 800 --broadcast --web
```

- `--broadcast` required for mobile/web QR receivers (no ACK).
- `--web` for web-compatible QR (no compression/encryption/FEC).
- For the web **Optical** tab use the OTF1 grid mode instead:

```bash
airqr send ./photo.jpg --optical --frame-interval 1.2 --qr-scale 0.75
```

`--optical` targets a single file (max 1 GiB), computes SHA-256, displays timed META/DATA/END
frames, prompts for missing chunk ranges (`all`, `check`/`end`/`meta`, or e.g. `4,6,9-12`) to
start resend rounds, then sends a FINISH frame.

## Optical receiver tips

- Keep PC brightness high, avoid glare; keep the entire cyan frame visible.
- Tap the four frame corners in order: top-left, top-right, bottom-right, bottom-left.
- The receiver requires two matching CRC-valid reads per frame, persists chunks in IndexedDB,
  and verifies SHA-256 with Web Crypto before enabling Save/Share.
- If alignment is lost, tap **Reset alignment** and recalibrate.
