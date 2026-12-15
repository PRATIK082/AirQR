# AirQR Testing and Run Guide

This guide covers the three supported receive paths and the two send paths.

## 1. Prerequisites (PC / laptop)

From the repository root:

```powershell
py -3 -m pip install -r requirements.txt
```

or install the package once:

```powershell
py -3 -m pip install .
```

The `airqr` command is available after installing the package. Without installation, use one of:

```powershell
py -3 -m airqr --help
py -3 airqr_cli.py --help
airqr.bat --help
```

Python 3.10+ is required. Heavy libraries are imported only when the selected mode
needs them.

## 2. PC / laptop sender: choose the right mode

| Receiver | Command | PC webcam needed? |
|---|---|---|
| Phone web **Receive (QR)** tab | `py -3 -m airqr send "C:\path\file.bin" --web --broadcast` | No |
| Phone web **Optical** tab | `py -3 -m airqr send "C:\path\file.bin" --optical` | No |
| PC/phone AirQR QR receiver with ACK | `py -3 -m airqr send "C:\path\file.bin"` | **Yes** |
| Android APK receiver | `py -3 -m airqr send "C:\path\folder" --web --broadcast` | No |
| Android APK sender → PC | On phone: Choose file → Send. On PC: `py -3 -m airqr receive --dest .\received` | **Yes**, on the PC |

`--web` disables compression, encryption and FEC for the browser/native receivers.
`--broadcast` removes ACK/retransmission, so it is one-way and intended for
web/APK receivers. Plain `airqr send` is the bidirectional ACK mode and needs a
webcam on the sending PC to read the receiver's ACK QR code. It displays nothing
if the webcam cannot be opened; the CLI now explains this and suggests the
fallbacks instead of printing a traceback.

### PC → phone web (QR tab), step by step

1. On the PC, run:

   ```powershell
   py -3 -m airqr send "C:\D\Project\mcp\Test\generate_manifest.py" --web --broadcast
   ```

2. Press ENTER at the prompt. The sender loops QR frames.
3. Serve the web app over HTTPS. Either use GitHub Pages after the branch is
   merged and deployed, or locally:

   ```powershell
   py -3 framework\run.py --https
   ```

   Open `https://<PC-LAN-IP>:8766/index.html` on the phone and accept the
   self-signed certificate warning. Plain `http://<PC-LAN-IP>:8765` is **not**
   a secure context: mobile browsers block camera access there.
4. On the phone choose **Receive (QR)** → **Enable Camera** and point it at the
   PC screen.
5. The file downloads when the manifest, all chunks and the done marker arrive.
   The web receiver verifies SHA-256 before offering the file.

Stop the sender with CTRL+C. The timeline can be tuned with
`--frame-interval`, `--chunk-size`, `--qr-size` and `--manifest-chunk`.

### PC → phone web (Optical tab), step by step

1. On the PC, run:

   ```powershell
   py -3 -m airqr send "C:\path\file.bin" --optical
   ```

   Optical mode supports one file up to 1 GiB. It shows a 96x64 cell grid with
   a bright cyan calibration frame.
2. Press ENTER. The sender displays each grid frame for the configured interval
   (`--frame-interval`, default 1.2 s), then asks for missing chunks.
3. On the phone choose **Optical**, tap **Start camera**, and tap the four
   **corners of the cyan frame** in this order: top-left, top-right,
   bottom-right, bottom-left.
4. Keep the whole grid in view. The receiver uses two consecutive CRC-valid
   reads before accepting a frame.
5. If the receiver shows missing chunks, copy that list and enter it at the PC
   prompt (for example `4,6,9-12`, or `all`). Press ENTER to resend. If the END
   marker itself was missed, enter `check` (or `end`) to resend only META+END.
   Leave the prompt blank and press ENTER to send the FINISH frame.
6. Save or share the received file from the phone. The page verifies SHA-256
   and reports a mismatch instead of enabling the save button.

The optical sender now draws the cyan frame itself; without it the receiver
cannot tell where the four calibration corners are.

### PC → PC / normal ACK mode

Both sides need a camera:

```powershell
# receiving PC
py -3 -m airqr receive --dest .\received

# sending PC
py -3 -m airqr send "C:\path\file.bin"
```

The receiver shows an ACK QR after every chunk; the sender scans it with its
webcam. If there is no webcam, use `--web --broadcast` to a web receiver or
`--optical` instead.

## 3. Phone to PC

1. Start the receiver on the PC:

   ```powershell
   py -3 -m airqr receive --dest .\received
   ```

2. On the phone, open the web app (HTTPS/Pages) → **Send**, choose files, tap
   **Start Sending**, and hold the QR code in front of the PC webcam.
3. Or use the Android APK: **Send** → **Pick File** → **Send**, then point the
   PC webcam at the phone.

The receiver verifies SHA-256 and writes the file below `--dest`, preserving
safe relative paths.

## 4. Android APK receiver

1. Install the debug APK from
   `mobile\android\app\build\outputs\apk\debug\app-debug.apk`.
2. Start a sender:

   ```powershell
   py -3 -m airqr send "C:\path\file.bin" --web --broadcast
   ```

3. In the APK, open **Receive** → **Allow Camera** → **Start Scan**, then point
   it at the PC's QR loop.
4. Files are saved below **Downloads/AirQR** on Android 10+. On older Android
   versions they are saved in the app-specific external Downloads/AirQR
   directory, because the app does not request broad storage permission.

The APK currently accepts the QR protocol only, not the optical-grid tab; use
`--web --broadcast` for the APK. Compressed or encrypted input is rejected with
a clear message: resend with `--web`.

## 5. Offline single-file web receiver

```powershell
py -3 tools\build_offline_receiver.py
```

Copy `web\receive-offline.html` to the phone (USB/MTP) and open it in Chrome.
It contains no external requests and works from `file://`. Point it at a
`--web --broadcast` sender.

## 6. Automated checks

```powershell
py -3 -m pytest -q
node --check web\common.js
node --check web\receiver.js
node --check web\sender.js
node --check web\optical.js
node --check web\app.js
node --check web\sw.js
```

Android (Windows, Android Studio JBR + SDK):

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
& 'C:\Users\Brain\AppData\Local\Temp\opencode\gradle-8.7\bin\gradle.bat' `
  -p mobile\android assembleDebug bundleRelease --console=plain
```

Expected artifacts:

- `mobile\android\app\build\outputs\apk\debug\app-debug.apk`
- `mobile\android\app\build\outputs\bundle\release\app-release.aab`

## 7. Common problems

| Symptom | Cause | Fix |
|---|---|---|
| Phone camera never starts | Page opened over plain HTTP on a LAN address | Use `framework\run.py --https` or GitHub Pages; accept the certificate warning |
| `Cannot open camera #0` from `airqr send` | Plain ACK mode expects a PC webcam | Use `--web --broadcast` (QR tab) or `--optical` (Optical tab) for phone web receive |
| Phone web QR tab sees nothing | Sender is in normal ACK mode and crashed/waits for a webcam | Use `--web --broadcast`; wait for the sender to print the transfer ID and show QR frames |
| Optical receiver never calibrates | User has not tapped four corners, or sender frame is clipped | Keep the whole cyan frame visible; tap TL, TR, BR, BL; use Reset alignment if the camera moved |
| Optical frames rejected | Low contrast/glare/blur, or frame changes too quickly | Clean lens, raise PC brightness, increase `--frame-interval` |
| GitHub Pages URL returns 404 | The Pages workflow has not been merged/deployed to `main` | Use local HTTPS server or merge PR #6 after review |

## 8. Release builds

See [PLAY_STORE.md](PLAY_STORE.md) for the Play Store checklist, signing key
location, AAB path and upload steps.
