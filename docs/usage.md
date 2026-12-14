# AirQR Usage Guide

## PC ↔ Phone (QR mode)

### A. PC → Phone
1. On PC (sender):
   - Install: `pip install .`
   - Run: `airqr send ./my_folder --display image`
   - (Optional) Encrypt: `airqr send ./secret.zip --encrypt`
2. QR codes loop on the PC screen.
3. On phone (receiver): open the AirQR Web PWA (hosted at <https://pratik082.github.io/AirQR/>,
   or locally via `python framework/run.py`), tap **Receive (QR)** → **Enable Camera**, grant
   camera permission. Native Android app: install APK, use Receive tab and Start Scan.
4. Point the phone camera at the PC screen. Keep 30–50 cm distance, avoid glare.
5. Watch live progress (%, chunks received).
6. On completion, files verify SHA-256 and save to Downloads.

For laptop→mobile without ACKs, run broadcast mode:
```bash
airqr send ./folder --web --broadcast --chunk-size 800 --frame-interval 1.2 --qr-scale 0.75
```
- `--chunk-size 200-2000` (default 800): smaller = easier to scan but more frames.
- `--frame-interval 0.5-3.0s` (default 1.2): how long each QR stays. Use 2.0 if phone misses frames.
- `--qr-scale 0.3-1.0` (default 0.75): PC window size.
- `--manifest-chunk 800`: usually leave default.

Serve the web receiver locally if needed (phone and PC on same LAN for page load only):
```bash
python framework/run.py          # http://<PC-IP>:8765/index.html
python framework/run.py --https  # https://<PC-IP>:8766/index.html (self-signed cert)
```
Chrome blocks camera on plain `http://192.168.x.x`; use the GitHub Pages HTTPS site, the
`--https` server mode (accept the self-signed cert), or the Chrome insecure-origin flag for the
LAN origin. Never open `index.html` as `file://` from a file manager; use the single-file
`web/receive-offline.html` built by `tools/build_offline_receiver.py` for offline phone use.
The transfer itself is offline: the camera reads the screen, no file data goes over Wi-Fi.

### Optical grid mode (dense screen→camera, OTF1)
1. On PC: `airqr send ./file.bin --optical --frame-interval 1.2 --qr-scale 0.75`
   Press ENTER to start displaying frames (META → DATA chunks → END).
2. On phone: open the Web PWA **Optical (screen)** tab (or GitHub Pages) → **Start camera**.
3. Tap the four cyan-frame corners in order: top-left, top-right, bottom-right, bottom-left.
4. The receiver automatically tracks the frame, requires two matching CRC-valid reads per frame,
   persists chunks in IndexedDB, and shows missing ranges after END.
5. If chunks are missing, enter the missing list (or `all`, `check`/`end`/`meta`) in the PC
   resend prompt and press ENTER; a new round (`round_id+1`) is displayed.
6. Press ENTER on a blank resend prompt on the PC to send FINISH. When SHA-256 verification
   succeeds on the phone, tap **Save / Share received file**.

### B. Phone → PC
1. On phone (sender): open **Send** tab, pick files, adjust chunk/frame/QR size if needed,
   tap **Start Sending** (or use native Android/iOS sender).
2. On PC (receiver): `airqr receive --dest ./downloads --display image`
3. Point the PC webcam at the phone screen.
4. Progress and verification as above.

### C. Interrupted transfers
- AirQR transfers are stateless across runs on the CLI: re-run `airqr send ...` to restart.
  (There is no `--resume` flag; the web optical receiver does persist chunks in IndexedDB so
  resending the same `transfer_id`/round can fill only missing chunks. The sender CLI creates a
  new transfer id per invocation.)
- For missing frames mid-transfer, FEC recovers a few missing chunks automatically in QR mode;
  optical mode uses explicit resend rounds.

### D. Tips for reliability
- Use high brightness, avoid reflections, keep camera and screen steady.
- Larger files: use `--display ascii` only if no GUI; image mode auto-sizes.
- Point receiver's camera at sender's screen (data QRs); sender's camera at receiver's screen
  (ACK QRs) for PC↔PC.
- Optical mode is best for one file at a time; for multi-file folders use QR broadcast/native.

## PC ↔ PC (QR mode)
Run `airqr send ./folder` on one PC and `airqr receive --dest ./downloads` on the other with
webcams facing each other's screens; ACK/NAK and Reed-Solomon recovery run automatically.
