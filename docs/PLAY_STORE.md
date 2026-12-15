# AirQR Android — Play Store release guide

This guide covers the 1.1.0 Android release. The app is ready for an internal or closed test track before a production rollout.

## 1. Verified release state

| Item | Value |
|---|---|
| Package | `com.airqr.app` |
| Version | `1.1.0` (`versionCode` 2) |
| Min Android | 8.0 / API 26 |
| Target / compile API | 36 (Android 16) |
| Release bundle | `mobile/android/app/build/outputs/bundle/release/app-release.aab` |
| Debug APK | `mobile/android/app/build/outputs/apk/debug/app-debug.apk` |
| Signing | Upload key (keystore is local and ignored by Git) |
| Native libraries | `arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64`; 64-bit ELF pages are 16 KB aligned |
| Launcher icon | Adaptive + monochrome (Android 13+) + legacy PNGs for API 26–32 |
| Store icon | `mobile/android/store-assets/play-icon-512.png` |
| Feature graphic | `mobile/android/store-assets/feature-graphic-1024x500.png` |
| Privacy policy | `https://pratik082.github.io/AirQR/privacy.html` after the Pages workflow deploys `main` |

Play Console requirements that are already satisfied:

- Targets Android 16 (API 36), required for new apps and updates from 31 August 2026.
- 64-bit native libraries support 16 KB page sizes (verified `PT_LOAD p_align = 0x4000`).
- Adaptive launcher icon, monochrome themed icon, and legacy icon variants.
- Edge-to-edge layout for Android 15/16.
- No unnecessary permissions: only `CAMERA`; files are saved through MediaStore or the app-specific external directory.
- No analytics, ads, accounts, cloud storage, or network permission.
- Privacy policy page included in the Pages deployment.
- Signed Android App Bundle (AAB), not a debug APK.

## 2. Build the release bundle

Requirements: JDK 17+, Android SDK with platform 36, and Gradle 8.7+.

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
& 'C:\Users\Brain\AppData\Local\Temp\opencode\gradle-8.7\bin\gradle.bat' -p mobile/android bundleRelease
```

The verified output is:

```text
mobile/android/app/build/outputs/bundle/release/app-release.aab
```

The upload signing configuration reads `mobile/android/keystore.properties`, which is ignored by Git. Never commit it or the `.jks` file.

### Back up the upload key first

The generated upload key is **not** recoverable from Play Console. Before uploading, back up both:

- `C:\Users\Brain\.airqr\airqr-upload.jks`
- `mobile/android/keystore.properties` (contains the password)

Store them in a password manager or an encrypted offline drive. If this key is lost before Play App Signing is configured, future updates cannot be signed with the same upload key.

## 3. Create the Play Console app

1. Open [Play Console](https://play.google.com/console) and create an app.
2. App name: **AirQR — Offline File Transfer** (or keep **AirQR**).
3. Default language: English. App or game: App. Free or paid: Free.
4. Accept the developer Program Policies and US export declarations.
5. Enable **Play App Signing** and upload the first AAB. Google Play manages the app signing key; the local keystore is your upload key.

## 4. Store listing copy

Short description (80 characters max):

> Offline file transfer with animated QR codes. No Wi-Fi, cloud, or account.

Full description draft:

> AirQR moves files between a computer and an Android phone using only the sender's screen and the receiver's camera. No internet, Wi-Fi, Bluetooth, mobile data, account, pairing, or cloud service is required.
>
> • QR mode: point the phone at the PC's animated QR codes.
> • Optical grid mode: a high-density screen-to-camera grid for larger files.
> • SHA-256 verification before a file is saved.
> • Files stay on your devices. Nothing is uploaded.
> • Works with the AirQR web receiver and the native Android receiver.
> • Camera permission is used only for scanning transfer frames.
>
> AirQR is useful when networks are unavailable, locked down, or should not be used for a file.

## 5. Graphics and screenshots

Upload these prepared graphics:

- App icon: `mobile/android/store-assets/play-icon-512.png` — 512 × 512 PNG, full-bleed.
- Feature graphic: `mobile/android/store-assets/feature-graphic-1024x500.png` — 1024 × 500 PNG.
- Phone screenshots: capture at least 2 from a real device or emulator, showing:
  1. Receive screen with the camera preview.
  2. A completed transfer with the saved-file confirmation.
  3. Optional: the Send screen with a QR code.
- Tablet screenshots: add if you want tablet distribution; otherwise opt out of large-screen promotion.

The launcher icons in `mobile/android/app/src/main/res/` already cover mdpi, hdpi, xhdpi, xxhdpi, xxxhdpi, adaptive API 26+, and monochrome API 33+.

## 6. App content declarations

- **Data safety:** No data collected or shared. Files and transfer state stay on-device. No analytics, ads, or tracking SDKs.
- **Privacy policy:** `https://pratik082.github.io/AirQR/privacy.html`.
- **Permissions:** Camera only. Explain that the camera scans transfer frames; it does not record or upload images.
- **Ads:** No.
- **In-app purchases:** No.
- **Content rating:** Complete the questionnaire. The app has no user-generated content, violence, gambling, or mature content.
- **Target audience:** General productivity/tools audience; not designed for children.
- **Government app:** No.
- **News app:** No.
- **Financial features:** None.

## 7. Testing tracks

Recommended order:

1. **Internal testing** — add your own account, install from the Play internal-test link, and run the matrix in [TESTING.md](TESTING.md).
2. **Closed testing** — invite a small group with different Android versions (8, 12, 15, 16) and both camera orientations.
3. **Production** — staged rollout after the closed test has no crash/ANR reports.

Each upload must use a higher `versionCode`; update `mobile/android/app/build.gradle` before building.

## 8. Release checklist

- [ ] Back up upload keystore and password file.
- [ ] Build `bundleRelease` and verify the AAB is signed.
- [ ] Upload AAB to internal testing.
- [ ] Install from Play and test camera permission on a physical device.
- [ ] Test QR mode: PC `airqr send file --web --broadcast`.
- [ ] Test optical mode: PC `airqr send file --optical`.
- [ ] Test Android-to-PC sending (PC `airqr receive` with webcam).
- [ ] Test a file larger than 10 MB and a filename with spaces/Unicode.
- [ ] Verify SHA-256 success and file in Downloads/AirQR.
- [ ] Add 512 icon, feature graphic, screenshots, descriptions.
- [ ] Complete Data safety and content rating.
- [ ] Provide privacy policy URL.
- [ ] Run a closed test, then promote to production.
