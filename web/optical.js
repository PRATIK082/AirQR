// Optical-grid (OptiTransfer v1) receiver: PC screen -> mobile camera.
// Framework-free; shares CRC32 and byte helpers from common.js.

(() => {
  "use strict";

  const GRID_COLS = 96;
  const GRID_ROWS = 64;
  const CELL = 10;
  const FRAME_BYTES = 750;
  const HEADER_SIZE = 36;
  const MAX_PAYLOAD = FRAME_BYTES - HEADER_SIZE - 4;
  const CHUNK_SIZE_EXPECTED = 700;
  const MAX_FILE_SIZE = 1024 * 1024 * 1024; // 1 GiB safety limit for browser/mobile storage.
  const TYPE_META = 1, TYPE_DATA = 2, TYPE_END = 3, TYPE_FINISH = 4;
  // Mobile capture tuning. The receiver keeps scanning; it never advances the PC.
  // A frame is accepted only after two consecutive reads pass the frame CRC.
  const SCAN_INTERVAL_MS = 100;
  const REQUIRED_STABLE_READS = 2;
  const TRACKING_SEARCH_RADIUS_PX = 48;
  const TRACKING_COARSE_STEP_PX = 6;
  const TRACKING_MIN_CONTRAST = 34;
  const TRACKING_MIN_ACCURACY = 0.80;

  const el = id => document.getElementById(id);
  const video = el("opt-video");
  const overlay = el("opt-overlay");
  const overlayCtx = overlay.getContext("2d");
  const scratch = document.createElement("canvas");
  const scratchCtx = scratch.getContext("2d", { willReadFrequently: true });
  const cameraStatus = el("opt-cameraStatus");
  const transferStatus = el("opt-transferStatus");
  const startCameraButton = el("opt-startCamera");
  const stopCameraButton = el("opt-stopCamera");
  const resetCalibrationButton = el("opt-resetCalibration");
  const saveButton = el("opt-saveFile");

  const freeCells = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (!isFinderCell(c, r)) freeCells.push([c, r]);
    }
  }

  let stream = null;
  let scanTimer = null;
  let scanBusy = false;
  let calibrated = false;
  let calibrationPoints = [];
  let homography = null;
  let sampleIndices = null;
  let activeTransfer = null;
  let activeBlob = null;
  let activeBlobTransferId = null;
  let lastFrameKey = "";
  let pendingFrameKey = "";
  let pendingFrameCount = 0;
  let lastDecodeMessageAt = 0;
  let trackingFailures = 0;
  let wakeLockSentinel = null;
  let database = null;
  let storageMode = "opening";
  let storageReady = Promise.resolve();

  function setNotice(node, message, kind = "") {
    node.textContent = message;
    node.className = "notice" + (kind ? " " + kind : "");
  }

  function isFinderCell(c, r) {
    return (c < 6 && r < 6) || (c >= GRID_COLS - 6 && r < 6) ||
           (c >= GRID_COLS - 6 && r >= GRID_ROWS - 6) || (c < 6 && r >= GRID_ROWS - 6);
  }

  const FINDER_PATTERNS = [
    ["000000", "010100", "001101", "011000", "000101", "000000"],
    ["000000", "011000", "001010", "010111", "000001", "000000"],
    ["000000", "001011", "011000", "010010", "101000", "000000"],
    ["000000", "000110", "011001", "101000", "010100", "000000"]
  ];

  function finderBit(c, r) {
    let corner, localCol = c, localRow = r;
    if (c < 6 && r < 6) corner = 0;
    else if (c >= GRID_COLS - 6 && r < 6) { corner = 1; localCol = c - (GRID_COLS - 6); }
    else if (c >= GRID_COLS - 6 && r >= GRID_ROWS - 6) {
      corner = 2; localCol = c - (GRID_COLS - 6); localRow = r - (GRID_ROWS - 6);
    } else if (c < 6 && r >= GRID_ROWS - 6) { corner = 3; localRow = r - (GRID_ROWS - 6); }
    else return 0;
    return Number(FINDER_PATTERNS[corner][localRow][localCol]);
  }

  function drawCalibrationOverlay() {
    if (!overlay.width || !overlay.height) return;
    overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
    overlayCtx.lineWidth = Math.max(3, overlay.width / 500);
    overlayCtx.strokeStyle = calibrated ? "#36f59a" : "#ffe066";
    overlayCtx.fillStyle = calibrated ? "#36f59a" : "#ffe066";
    if (calibrationPoints.length > 1) {
      overlayCtx.beginPath();
      overlayCtx.moveTo(calibrationPoints[0].x, calibrationPoints[0].y);
      for (let i = 1; i < calibrationPoints.length; i++) overlayCtx.lineTo(calibrationPoints[i].x, calibrationPoints[i].y);
      if (calibrated) overlayCtx.closePath();
      overlayCtx.stroke();
    }
    calibrationPoints.forEach((p, i) => {
      overlayCtx.beginPath();
      overlayCtx.arc(p.x, p.y, Math.max(8, overlay.width / 100), 0, Math.PI * 2);
      overlayCtx.fill();
      overlayCtx.fillStyle = "#071117";
      overlayCtx.font = `bold ${Math.max(14, overlay.width / 45)}px system-ui`;
      overlayCtx.textAlign = "center";
      overlayCtx.textBaseline = "middle";
      overlayCtx.fillText(String(i + 1), p.x, p.y);
      overlayCtx.fillStyle = calibrated ? "#36f59a" : "#ffe066";
    });
  }

  function resetCalibration() {
    calibrated = false;
    lastFrameKey = "";
    pendingFrameKey = "";
    pendingFrameCount = 0;
    trackingFailures = 0;
    calibrationPoints = [];
    homography = null;
    sampleIndices = null;
    drawCalibrationOverlay();
    resetCalibrationButton.disabled = !stream;
    el("opt-calibrationHint").textContent = "Tap the four corners of the cyan frame around the grid in order: 1 top-left, 2 top-right, 3 bottom-right, 4 bottom-left.";
    setNotice(cameraStatus, stream ? "Camera running. Tap the four cyan-frame corners to align." : "Camera is stopped.");
  }

  function cross(a, b, c) {
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  }

  function validateQuad(points) {
    if (points.length !== 4) return false;
    const crosses = [
      cross(points[0], points[1], points[2]),
      cross(points[1], points[2], points[3]),
      cross(points[2], points[3], points[0]),
      cross(points[3], points[0], points[1])
    ];
    if (crosses.some(v => Math.abs(v) < 100)) return false;
    const sign = Math.sign(crosses[0]);
    return crosses.every(v => Math.sign(v) === sign);
  }

  function solveLinearSystem(matrix, rhs) {
    const n = rhs.length;
    const a = matrix.map((row, i) => row.slice().concat(rhs[i]));
    for (let col = 0; col < n; col++) {
      let pivot = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
      if (Math.abs(a[pivot][col]) < 1e-10) throw new Error("The four calibration points are too close or nearly in a straight line.");
      [a[col], a[pivot]] = [a[pivot], a[col]];
      const divisor = a[col][col];
      for (let j = col; j <= n; j++) a[col][j] /= divisor;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = a[r][col];
        for (let j = col; j <= n; j++) a[r][j] -= factor * a[col][j];
      }
    }
    return a.map(row => row[n]);
  }

  function makeHomography(points) {
    const target = [[0, 0], [GRID_COLS * CELL, 0], [GRID_COLS * CELL, GRID_ROWS * CELL], [0, GRID_ROWS * CELL]];
    const matrix = [], rhs = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = target[i];
      const u = points[i].x, v = points[i].y;
      matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); rhs.push(u);
      matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y]); rhs.push(v);
    }
    return solveLinearSystem(matrix, rhs);
  }

  function mapPoint(h, x, y) {
    const denominator = h[6] * x + h[7] * y + 1;
    if (Math.abs(denominator) < 1e-10) throw new Error("Invalid camera alignment. Please calibrate again.");
    return {
      x: (h[0] * x + h[1] * y + h[2]) / denominator,
      y: (h[3] * x + h[4] * y + h[5]) / denominator
    };
  }

  function buildSampleIndexMap() {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h || !homography) throw new Error("Camera is not ready.");
    const map = new Uint32Array(freeCells.length * 5);
    const offsets = [[0, 0], [-1.7, 0], [1.7, 0], [0, -1.7], [0, 1.7]];
    let k = 0;
    for (const [c, r] of freeCells) {
      const cx = (c + 0.5) * CELL;
      const cy = (r + 0.5) * CELL;
      for (const [dx, dy] of offsets) {
        const p = mapPoint(homography, cx + dx, cy + dy);
        const px = Math.round(p.x), py = Math.round(p.y);
        if (px < 0 || py < 0 || px >= w || py >= h) throw new Error("The optical frame is outside the camera view. Recalibrate with all four corners visible.");
        map[k++] = (py * w + px) * 4;
      }
    }
    sampleIndices = map;
  }

  // The sender reserves four distinctive 6x6 finder patterns. Track each one
  // on every camera image so small handheld movement does not invalidate the
  // original four-point calibration.
  const finderMarkers = [
    { corner: 0, col0: 0, row0: 0 },
    { corner: 1, col0: GRID_COLS - 6, row0: 0 },
    { corner: 2, col0: GRID_COLS - 6, row0: GRID_ROWS - 6 },
    { corner: 3, col0: 0, row0: GRID_ROWS - 6 }
  ];

  function makeMarkerSamples(marker) {
    const samples = [];
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        const gridCol = marker.col0 + c;
        const gridRow = marker.row0 + r;
        const point = mapPoint(homography, (gridCol + 0.5) * CELL, (gridRow + 0.5) * CELL);
        samples.push({ x: point.x, y: point.y, expected: finderBit(gridCol, gridRow) });
      }
    }
    return samples;
  }

  function scoreMarkerOffset(imageData, samples, dx, dy) {
    const width = imageData.width;
    const height = imageData.height;
    const data = imageData.data;
    let darkSum = 0, darkCount = 0, lightSum = 0, lightCount = 0;
    const values = new Uint8Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      const x = Math.round(sample.x + dx);
      const y = Math.round(sample.y + dy);
      if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) return null;
      const index = (y * width + x) * 4;
      const value = (77 * data[index] + 150 * data[index + 1] + 29 * data[index + 2]) >> 8;
      values[i] = value;
      if (sample.expected) { lightSum += value; lightCount++; }
      else { darkSum += value; darkCount++; }
    }
    if (!darkCount || !lightCount) return null;
    const darkMean = darkSum / darkCount;
    const lightMean = lightSum / lightCount;
    const contrast = lightMean - darkMean;
    const threshold = (darkMean + lightMean) / 2;
    let matches = 0;
    for (let i = 0; i < samples.length; i++) {
      if ((values[i] > threshold ? 1 : 0) === samples[i].expected) matches++;
    }
    const accuracy = matches / samples.length;
    return { score: contrast * accuracy, contrast, accuracy };
  }

  function findMarkerOffset(imageData, marker) {
    const samples = makeMarkerSamples(marker);
    const radius = TRACKING_SEARCH_RADIUS_PX;
    const step = TRACKING_COARSE_STEP_PX;
    let coarseBest = { score: -Infinity, dx: 0, dy: 0 };
    for (let dy = -radius; dy <= radius; dy += step) {
      for (let dx = -radius; dx <= radius; dx += step) {
        const result = scoreMarkerOffset(imageData, samples, dx, dy);
        if (result && result.score > coarseBest.score) coarseBest = { ...result, dx, dy };
      }
    }
    // A sharp cell has a small flat area of equally good pixel offsets. Average
    // that plateau to align near the centre of each cell, not its leading edge.
    let bestScore = -Infinity, bestX = 0, bestY = 0, bestCount = 0;
    for (let dy = Math.max(-radius, coarseBest.dy - step); dy <= Math.min(radius, coarseBest.dy + step); dy++) {
      for (let dx = Math.max(-radius, coarseBest.dx - step); dx <= Math.min(radius, coarseBest.dx + step); dx++) {
        const result = scoreMarkerOffset(imageData, samples, dx, dy);
        if (!result) continue;
        if (result.score > bestScore + 0.25) {
          bestScore = result.score; bestX = dx; bestY = dy; bestCount = 1;
        } else if (Math.abs(result.score - bestScore) <= 0.25) {
          bestX += dx; bestY += dy; bestCount++;
        }
      }
    }
    if (!bestCount) return null;
    const dx = Math.round(bestX / bestCount);
    const dy = Math.round(bestY / bestCount);
    const best = scoreMarkerOffset(imageData, samples, dx, dy);
    if (!best || best.contrast < TRACKING_MIN_CONTRAST || best.accuracy < TRACKING_MIN_ACCURACY) return null;
    if (Math.abs(dx) >= radius || Math.abs(dy) >= radius) return null;
    return { ...best, dx, dy };
  }

  function trackFinderPatterns(imageData) {
    if (!homography || calibrationPoints.length !== 4) return false;
    const shifts = [];
    for (const marker of finderMarkers) {
      const found = findMarkerOffset(imageData, marker);
      if (!found) {
        trackingFailures++;
        return false;
      }
      shifts[marker.corner] = { x: found.dx, y: found.dy };
    }
    trackingFailures = 0;
    let maxMove = 0;
    const nextPoints = calibrationPoints.map((point, index) => {
      const shift = shifts[index];
      maxMove = Math.max(maxMove, Math.abs(shift.x), Math.abs(shift.y));
      // Ignore one-pixel noise, but apply real camera movement immediately.
      if (Math.abs(shift.x) <= 1 && Math.abs(shift.y) <= 1) return point;
      return { x: point.x + shift.x, y: point.y + shift.y };
    });
    if (maxMove > 1) {
      calibrationPoints = nextPoints;
      homography = makeHomography(calibrationPoints);
      buildSampleIndexMap();
      drawCalibrationOverlay();
      return true;
    }
    return false;
  }

  overlay.addEventListener("pointerdown", event => {
    if (!stream || !video.videoWidth || calibrated) return;
    const rect = overlay.getBoundingClientRect();
    const x = (event.clientX - rect.left) * overlay.width / rect.width;
    const y = (event.clientY - rect.top) * overlay.height / rect.height;
    calibrationPoints.push({ x, y });
    drawCalibrationOverlay();
    if (calibrationPoints.length < 4) {
      el("opt-calibrationHint").textContent = `Corner ${calibrationPoints.length} of 4 selected. Next: ${["top-left", "top-right", "bottom-right", "bottom-left"][calibrationPoints.length]}.`;
      return;
    }
    try {
      if (!validateQuad(calibrationPoints)) throw new Error("The points do not form a valid rectangle. Reset and tap the corners in clockwise order.");
      homography = makeHomography(calibrationPoints);
      buildSampleIndexMap();
      calibrated = true;
      drawCalibrationOverlay();
      resetCalibrationButton.disabled = false;
      el("opt-calibrationHint").textContent = "Alignment complete. Auto-scan is active. Small camera movements are tracked; wait for the phone's green frame-accepted status before advancing on the PC.";
      el("opt-scanDot").classList.add("live");
      el("opt-scanState").textContent = "Auto-scanning · waiting for frame";
      setNotice(cameraStatus, "Aligned. Continuously scanning and tracking the four corner markers…", "good");
    } catch (error) {
      calibrationPoints = [];
      homography = null;
      sampleIndices = null;
      drawCalibrationOverlay();
      setNotice(cameraStatus, error.message, "error");
    }
  });

  async function requestScreenWakeLock() {
    if (!navigator.wakeLock || !navigator.wakeLock.request) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => { wakeLockSentinel = null; });
    } catch (_) {
      // Wake Lock is optional; some Safari/device states do not support it.
    }
  }

  async function optimizeCameraTrack() {
    try {
      const track = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
      if (!track || !track.getCapabilities || !track.applyConstraints) return;
      const capabilities = track.getCapabilities();
      const advanced = {};
      if (Array.isArray(capabilities.focusMode) && capabilities.focusMode.includes("continuous")) {
        advanced.focusMode = "continuous";
      }
      if (Array.isArray(capabilities.exposureMode) && capabilities.exposureMode.includes("continuous")) {
        advanced.exposureMode = "continuous";
      }
      if (Object.keys(advanced).length) await track.applyConstraints({ advanced: [advanced] });
    } catch (_) {
      // Keep the browser's default autofocus/exposure if manual tuning is unsupported.
    }
  }

  async function startCamera() {
    if (!window.isSecureContext) {
      setNotice(cameraStatus, "Camera blocked: this page is not a secure browser context. This browser does not allow camera access from the way this local HTML file was opened.", "error");
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      setNotice(cameraStatus, "Camera API unavailable. Open the HTML file in a current Safari or Chrome browser; some file viewers do not expose camera access.", "error");
      return;
    }
    startCameraButton.disabled = true;
    setNotice(cameraStatus, "Preparing local storage and requesting camera permission…", "warn");
    try {
      await storageReady;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 30 }
        }
      });
      video.srcObject = stream;
      await video.play();
      await optimizeCameraTrack();
      await requestScreenWakeLock();
      overlay.width = video.videoWidth;
      overlay.height = video.videoHeight;
      scratch.width = video.videoWidth;
      scratch.height = video.videoHeight;
      el("opt-cameraStage").style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
      stopCameraButton.disabled = false;
      resetCalibrationButton.disabled = false;
      resetCalibration();
      setNotice(cameraStatus, `Camera running (${video.videoWidth} × ${video.videoHeight}). Calibrate the four corners once.`, "good");
      el("opt-scanState").textContent = "Camera on · waiting for alignment";
      scanLoop();
    } catch (error) {
      if (stream) stream.getTracks().forEach(track => track.stop());
      stream = null;
      video.srcObject = null;
      startCameraButton.disabled = false;
      let help = "Camera could not be started.";
      if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") help = "Camera permission was denied. Allow camera access for Safari/Chrome in the phone's settings, reload this page, and try again.";
      else if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") help = "No camera was found on this device.";
      else if (error.name === "NotReadableError" || error.name === "TrackStartError") help = "The camera is busy or unavailable. Close other camera apps and try again.";
      else if (error.name === "OverconstrainedError" || error.name === "ConstraintNotSatisfiedError") help = "The requested camera mode is unsupported. Try another browser or camera.";
      else if (error.name === "SecurityError") help = "The browser security policy blocked camera access. A local file page may not be permitted by this browser.";
      setNotice(cameraStatus, `${help} (${error.name || "Error"}: ${error.message || "no details"})`, "error");
    }
  }

  async function stopCamera() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    if (wakeLockSentinel) {
      try { await wakeLockSentinel.release(); } catch (_) {}
      wakeLockSentinel = null;
    }
    scanBusy = false;
    startCameraButton.disabled = false;
    stopCameraButton.disabled = true;
    resetCalibrationButton.disabled = true;
    resetCalibration();
    setNotice(cameraStatus, "Camera stopped.");
  }

  function scanLoop() {
    if (!stream) return;
    scanTimer = setTimeout(async () => {
      if (stream && calibrated && !scanBusy) await scanOneFrame();
      if (stream) scanLoop();
    }, SCAN_INTERVAL_MS);
  }

  function otsuThreshold(values) {
    const hist = new Uint32Array(256);
    let sum = 0;
    for (let i = 0; i < values.length; i++) { hist[values[i]]++; sum += values[i]; }
    let sumBackground = 0, weightBackground = 0, bestVariance = -1, threshold = 127;
    const total = values.length;
    for (let t = 0; t < 256; t++) {
      weightBackground += hist[t];
      if (!weightBackground) continue;
      const weightForeground = total - weightBackground;
      if (!weightForeground) break;
      sumBackground += t * hist[t];
      const meanBackground = sumBackground / weightBackground;
      const meanForeground = (sum - sumBackground) / weightForeground;
      const variance = weightBackground * weightForeground * Math.pow(meanBackground - meanForeground, 2);
      if (variance > bestVariance) { bestVariance = variance; threshold = t; }
    }
    let darkSum = 0, darkCount = 0, lightSum = 0, lightCount = 0;
    for (let t = 0; t <= threshold; t++) { darkSum += t * hist[t]; darkCount += hist[t]; }
    for (let t = threshold + 1; t < 256; t++) { lightSum += t * hist[t]; lightCount += hist[t]; }
    const darkMean = darkCount ? darkSum / darkCount : 0;
    const lightMean = lightCount ? lightSum / lightCount : 255;
    return { threshold, contrast: lightMean - darkMean };
  }

  function decodeFrameFromImage(imageData) {
    if (!sampleIndices) return null;
    const rgba = imageData.data;
    const values = new Uint8Array(freeCells.length);
    let p = 0;
    for (let i = 0; i < sampleIndices.length; i += 5) {
      let total = 0;
      for (let j = 0; j < 5; j++) {
        const idx = sampleIndices[i + j];
        const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
        total += (77 * r + 150 * g + 29 * b) >> 8;
      }
      values[p++] = Math.round(total / 5);
    }
    const threshold = otsuThreshold(values);
    if (threshold.contrast < 36) return null;

    const bytes = new Uint8Array(FRAME_BYTES);
    let byteIndex = 0, bitCount = 0, current = 0;
    for (let i = 0; i < values.length; i++) {
      current = (current << 1) | (values[i] > threshold.threshold ? 1 : 0);
      bitCount++;
      if (bitCount === 8) {
        bytes[byteIndex++] = current;
        current = 0;
        bitCount = 0;
      }
    }
    return parseOpticalFrame(bytes);
  }

  function parseOpticalFrame(bytes) {
    if (bytes.length !== FRAME_BYTES || bytes[0] !== 0x4f || bytes[1] !== 0x54 || bytes[2] !== 0x46 || bytes[3] !== 0x31) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint8(4);
    const type = view.getUint8(5);
    if (version !== 1 || ![TYPE_META, TYPE_DATA, TYPE_END, TYPE_FINISH].includes(type)) return null;
    const payloadLength = view.getUint16(22, false);
    if (payloadLength > MAX_PAYLOAD) return null;
    const bodyLength = HEADER_SIZE + payloadLength;
    const expectedCrc = view.getUint32(bodyLength, false);
    const actualCrc = crc32(bytes.subarray(0, bodyLength));
    if (expectedCrc !== actualCrc) return null;
    const transferId = Array.from(bytes.subarray(6, 14)).map(v => v.toString(16).padStart(2, "0")).join("");
    const sequence = view.getUint32(14, false);
    const total = view.getUint32(18, false);
    const fileSizeBig = view.getBigUint64(24, false);
    if (fileSizeBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const fileSize = Number(fileSizeBig);
    const chunkSize = view.getUint16(32, false);
    const roundId = view.getUint16(34, false);
    if (!roundId || chunkSize !== CHUNK_SIZE_EXPECTED || fileSize > MAX_FILE_SIZE) return null;
    const expectedTotal = Math.ceil(fileSize / chunkSize);
    if (expectedTotal !== total) return null;
    if (type === TYPE_DATA && (sequence < 1 || sequence > total)) return null;
    if (type !== TYPE_DATA && sequence !== 0) return null;
    return { type, transferId, sequence, total, payload: bytes.slice(HEADER_SIZE, bodyLength), fileSize, chunkSize, roundId, frameCrc: expectedCrc };
  }

  async function scanOneFrame() {
    scanBusy = true;
    try {
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      scratchCtx.drawImage(video, 0, 0, scratch.width, scratch.height);
      const imageData = scratchCtx.getImageData(0, 0, scratch.width, scratch.height);
      // Re-track the corner fiducials every scan. If one marker is blurred or
      // temporarily occluded, keep the last good alignment and retry next time.
      trackFinderPatterns(imageData);
      const frame = decodeFrameFromImage(imageData);
      if (!frame) {
        pendingFrameKey = "";
        pendingFrameCount = 0;
        const now = Date.now();
        if (now - lastDecodeMessageAt > 1000) {
          const trackingHelp = trackingFailures >= 5
            ? " Corner tracking is struggling; bring the full outlined frame into view or reset alignment."
            : "";
          setNotice(cameraStatus, `Auto-scanning. No complete CRC-valid frame yet; waiting for a sharp, steady view.${trackingHelp}`);
          el("opt-scanState").textContent = trackingFailures >= 5 ? "Reacquiring frame alignment" : "Auto-scanning · seeking frame";
          lastDecodeMessageAt = now;
        }
        return;
      }

      const key = `${frame.transferId}:${frame.roundId}:${frame.type}:${frame.sequence}:${frame.frameCrc}`;
      if (key === lastFrameKey) {
        pendingFrameKey = "";
        pendingFrameCount = 0;
        return;
      }
      if (key === pendingFrameKey) {
        pendingFrameCount++;
      } else {
        pendingFrameKey = key;
        pendingFrameCount = 1;
      }
      if (pendingFrameCount < REQUIRED_STABLE_READS) {
        el("opt-scanState").textContent = `Valid frame found · confirming ${pendingFrameCount}/${REQUIRED_STABLE_READS}`;
        return;
      }

      // handleFrame stores a unique chunk once; duplicate captures are ignored.
      await handleFrame(frame);
      lastFrameKey = key;
      pendingFrameKey = "";
      pendingFrameCount = 0;
      const label = frame.type === TYPE_DATA
        ? `chunk ${frame.sequence.toLocaleString()}/${frame.total.toLocaleString()}`
        : frame.type === TYPE_META ? "transfer metadata"
        : frame.type === TYPE_END ? `END of round ${frame.roundId}` : "FINISH marker";
      setNotice(cameraStatus, `Captured ${label}. Auto-scanning remains active — ready for the next PC frame.`, "good");
      el("opt-scanDot").classList.add("live");
      el("opt-scanState").textContent = `Frame accepted · ${label} · ready for next`;
    } catch (error) {
      pendingFrameKey = "";
      pendingFrameCount = 0;
      const message = error && error.name === "QuotaExceededError"
        ? "Browser storage is full. Free space, then resend the missing chunks."
        : (error.message || String(error));
      setNotice(transferStatus, message, "error");
      el("opt-scanState").textContent = "Frame rejected · retrying automatically";
    } finally {
      scanBusy = false;
    }
  }

  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Browser storage request failed."));
    });
  }

  async function openDatabase() {
    if (!("indexedDB" in window)) throw new Error("IndexedDB is unavailable in this browser.");
    const request = indexedDB.open("OptiTransferOfflineStore", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("transfers")) db.createObjectStore("transfers", { keyPath: "id" });
      if (!db.objectStoreNames.contains("chunks")) {
        const store = db.createObjectStore("chunks", { keyPath: "id" });
        store.createIndex("byTransfer", "transferId", { unique: false });
      }
    };
    return requestToPromise(request);
  }

  async function initStorage() {
    try {
      database = await openDatabase();
      storageMode = "indexeddb";
      el("opt-storageNotice").textContent = "Persistent browser storage is available. Chunks can survive a page refresh (subject to browser storage limits).";
    } catch (error) {
      database = null;
      storageMode = "memory";
      el("opt-storageNotice").textContent = `Persistent storage is unavailable (${error.message}). This session will use memory only; keep this page open until the transfer is saved.`;
      el("opt-storageNotice").className = "small warn-text";
    }
  }

  const memoryTransfers = new Map();
  const memoryChunks = new Map();

  async function storeGet(storeName, key) {
    if (!database) return storeName === "transfers" ? memoryTransfers.get(key) || null : memoryChunks.get(key) || null;
    const tx = database.transaction(storeName, "readonly");
    return requestToPromise(tx.objectStore(storeName).get(key));
  }

  async function storePut(storeName, value) {
    if (!database) {
      if (storeName === "transfers") memoryTransfers.set(value.id, value);
      else memoryChunks.set(value.id, value);
      return;
    }
    const tx = database.transaction(storeName, "readwrite");
    const request = tx.objectStore(storeName).put(value);
    await requestToPromise(request);
  }

  async function getChunkKeys(transferId) {
    if (!database) {
      const prefix = transferId + ":";
      return Array.from(memoryChunks.keys()).filter(key => key.startsWith(prefix));
    }
    const tx = database.transaction("chunks", "readonly");
    const index = tx.objectStore("chunks").index("byTransfer");
    return requestToPromise(index.getAllKeys(IDBKeyRange.only(transferId)));
  }

  async function getChunkCount(transferId) {
    if (!database) {
      const prefix = transferId + ":";
      let count = 0;
      for (const key of memoryChunks.keys()) if (key.startsWith(prefix)) count++;
      return count;
    }
    const tx = database.transaction("chunks", "readonly");
    return requestToPromise(tx.objectStore("chunks").index("byTransfer").count(IDBKeyRange.only(transferId)));
  }

  async function ensureTransfer(frame, metadata = null) {
    let record = await storeGet("transfers", frame.transferId);
    if (record && (record.fileSize !== frame.fileSize || record.total !== frame.total || record.chunkSize !== frame.chunkSize)) {
      throw new Error("Transfer header does not match the previously stored transfer. Do not mix frames from different files.");
    }
    if (!record) {
      record = {
        id: frame.transferId,
        filename: "received_file.bin",
        sha256: "",
        fileSize: frame.fileSize,
        total: frame.total,
        chunkSize: frame.chunkSize,
        receivedCount: 0,
        createdAt: Date.now(),
        lastRound: 0,
        finished: false
      };
    }
    if (metadata) {
      if (metadata.protocol !== 1 || typeof metadata.filename !== "string" || !/^[0-9a-f]{64}$/i.test(metadata.sha256 || "")) {
        throw new Error("The sender's file metadata is invalid or unsupported.");
      }
      if (metadata.filename.length > 255 || metadata.filename.includes("\0")) throw new Error("The received filename is invalid.");
      if (record.sha256 && record.sha256.toLowerCase() !== metadata.sha256.toLowerCase()) {
        throw new Error("The SHA-256 metadata changed during this transfer. Start a new transfer instead of mixing files.");
      }
      record.filename = safeFilename(metadata.filename);
      record.sha256 = metadata.sha256.toLowerCase();
    }
    record.updatedAt = Date.now();
    await storePut("transfers", record);
    activeTransfer = record;
    return record;
  }

  function safeFilename(name) {
    const cleaned = name.replace(/[\\/\u0000-\u001f]/g, "_").trim();
    return cleaned || "received_file.bin";
  }

  function parseMetadata(payload) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
      return JSON.parse(text);
    } catch (_) {
      throw new Error("Could not read transfer metadata. The frame may be damaged; wait for the next META or END frame.");
    }
  }

  async function handleFrame(frame) {
    let metadata = null;
    if (frame.type === TYPE_META || frame.type === TYPE_END || frame.type === TYPE_FINISH) {
      metadata = parseMetadata(frame.payload);
    }
    const record = await ensureTransfer(frame, metadata);
    record.lastRound = Math.max(record.lastRound || 0, frame.roundId);
    record.updatedAt = Date.now();

    if (frame.type === TYPE_DATA) {
      const expectedLength = Math.min(frame.chunkSize, frame.fileSize - (frame.sequence - 1) * frame.chunkSize);
      if (expectedLength <= 0 || frame.payload.length !== expectedLength) throw new Error(`Chunk ${frame.sequence} has an unexpected length and was rejected.`);
      const chunkId = `${frame.transferId}:${frame.sequence}`;
      const existing = await storeGet("chunks", chunkId);
      if (existing) {
        const oldData = new Uint8Array(existing.data);
        if (!bytesEqual(oldData, frame.payload)) throw new Error(`Conflicting valid copies of chunk ${frame.sequence} were received. Restart this transfer to avoid mixing data.`);
      } else {
        const dataCopy = frame.payload.buffer.slice(frame.payload.byteOffset, frame.payload.byteOffset + frame.payload.byteLength);
        await storePut("chunks", { id: chunkId, transferId: frame.transferId, sequence: frame.sequence, data: dataCopy });
      }
      record.receivedCount = await getChunkCount(frame.transferId);
      await storePut("transfers", record);
      setNotice(transferStatus, `Received chunk ${frame.sequence.toLocaleString()} of ${frame.total.toLocaleString()} (round ${frame.roundId}).`, "good");
    } else if (frame.type === TYPE_META) {
      record.receivedCount = await getChunkCount(frame.transferId);
      await storePut("transfers", record);
      setNotice(transferStatus, `Transfer identified: ${record.filename}. Receiving numbered chunks…`, "good");
    } else if (frame.type === TYPE_END) {
      record.receivedCount = await getChunkCount(frame.transferId);
      await storePut("transfers", record);
      await refreshMissing(record);
      setNotice(transferStatus, `END received for round ${frame.roundId}. Checking the complete chunk set…`, "warn");
    } else if (frame.type === TYPE_FINISH) {
      record.finished = true;
      record.receivedCount = await getChunkCount(frame.transferId);
      await storePut("transfers", record);
      await refreshMissing(record);
      setNotice(transferStatus, "FINISH marker received from the PC sender. Checking whether the file is complete…", "warn");
    }

    await updateTransferDisplay(record);
    if (record.receivedCount === record.total && record.sha256) await assembleAndVerify(record);
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  async function refreshMissing(record) {
    const keys = await getChunkKeys(record.id);
    const sequences = keys.map(key => Number(String(key).slice(String(key).lastIndexOf(":") + 1))).filter(Number.isFinite).sort((a, b) => a - b);
    const ranges = [];
    let expected = 1;
    for (const seq of sequences) {
      if (seq < expected) continue;
      if (seq > record.total) continue;
      if (seq > expected) ranges.push(expected === seq - 1 ? `${expected}` : `${expected}-${seq - 1}`);
      expected = seq + 1;
    }
    if (expected <= record.total) ranges.push(expected === record.total ? `${expected}` : `${expected}-${record.total}`);
    const missingCount = Math.max(0, record.total - sequences.length);
    el("opt-missingCount").textContent = missingCount ? `${missingCount.toLocaleString()} chunk(s) missing` : "No missing chunks detected";
    el("opt-missingCount").className = missingCount ? "warn-text" : "good-text";
    let text = ranges.join(",");
    if (text.length > 45000) text = text.slice(0, 45000) + "… (list shortened; enter 'all' on the PC to resend everything)";
    el("opt-missingList").value = text;
    el("opt-copyMissing").disabled = !text;
    return { missingCount, text };
  }

  async function updateTransferDisplay(record) {
    const received = record.receivedCount || 0;
    const total = record.total || 0;
    const pct = total === 0 ? 100 : Math.min(100, received / total * 100);
    el("opt-fileInfo").textContent = `${record.filename} · ${formatSize(record.fileSize)} · transfer ${record.id}`;
    el("opt-progressText").textContent = `${received.toLocaleString()} / ${total.toLocaleString()}`;
    el("opt-progressBar").style.width = `${pct}%`;
    el("opt-roundInfo").textContent = `Latest round seen: ${record.lastRound || 0}`;
    if (received < total) el("opt-integrityStatus").textContent = "Waiting for all chunks before SHA-256 verification.";
    if (record.total === 0 && record.sha256) el("opt-integrityStatus").textContent = "Empty file: ready for SHA-256 verification.";
    if (record.receivedCount === record.total && record.sha256) {
      el("opt-integrityStatus").textContent = "All chunks present. Verifying SHA-256…";
    }
  }

  function formatSize(bytes) {
    let value = bytes;
    const units = ["B", "KB", "MB", "GB"];
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
    return index === 0 ? `${Math.round(value)} B` : `${value.toFixed(2)} ${units[index]}`;
  }

  let assemblingId = "";
  async function assembleAndVerify(record) {
    if (activeBlob && activeBlobTransferId === record.id) return;
    if (assemblingId === record.id) return;
    assemblingId = record.id;
    setNotice(transferStatus, "All chunk numbers are present. Rebuilding file and checking SHA-256?", "warn");
    el("opt-integrityStatus").textContent = "Reading stored chunks for SHA-256 verification?";
    try {
      const parts = [];
      for (let seq = 1; seq <= record.total; seq++) {
        const item = await storeGet("chunks", `${record.id}:${seq}`);
        if (!item) throw new Error(`Chunk ${seq} disappeared from browser storage. It will be requested again.`);
        const bytes = new Uint8Array(item.data);
        const expected = Math.min(record.chunkSize, record.fileSize - (seq - 1) * record.chunkSize);
        if (bytes.length !== expected) throw new Error(`Stored chunk ${seq} has an invalid length.`);
        parts.push(bytes);
        if (seq % 200 === 0) el("opt-integrityStatus").textContent = `Reading chunks? ${seq.toLocaleString()} / ${record.total.toLocaleString()}`;
      }
      const blob = new Blob(parts, { type: mimeTypeFor(record.filename) });
      if (blob.size !== record.fileSize) throw new Error("Reconstructed file size does not match the sender's file size.");
      if (!globalThis.crypto || !crypto.subtle || !crypto.subtle.digest) {
        throw new Error("Web Crypto SHA-256 is unavailable in this browser. Open the HTTPS page in a current browser.");
      }
      el("opt-integrityStatus").textContent = "Calculating SHA-256 with Web Crypto?";
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const actualHash = bytesToHex(new Uint8Array(digest));
      if (actualHash.toLowerCase() !== record.sha256.toLowerCase()) {
        activeBlob = null;
        activeBlobTransferId = null;
        el("opt-saveArea").classList.add("hidden");
        el("opt-integrityStatus").textContent = `SHA-256 mismatch. Expected ${record.sha256}, received ${actualHash}. Resend all chunks from the PC.`;
        setNotice(transferStatus, "Integrity check failed. The file will not be offered for saving. Enter 'all' on the PC and resend every chunk.", "error");
        el("opt-missingCount").textContent = "All chunk slots are present, but file integrity failed";
        el("opt-missingCount").className = "error-text";
        el("opt-missingList").value = "all";
        el("opt-copyMissing").disabled = false;
        return;
      }
      activeBlob = blob;
      activeBlobTransferId = record.id;
      el("opt-saveArea").classList.remove("hidden");
      el("opt-integrityStatus").textContent = `SHA-256 verified: ${actualHash}`;
      setNotice(transferStatus, `SUCCESS ? ${record.filename} is complete and verified. Save it to the phone.`, "good");
      el("opt-missingCount").textContent = "No missing chunks. Transfer complete.";
      el("opt-missingCount").className = "good-text";
      el("opt-missingList").value = "";
      el("opt-copyMissing").disabled = true;
    } catch (error) {
      setNotice(transferStatus, error.message || String(error), "error");
      el("opt-integrityStatus").textContent = "Could not complete reconstruction. Check browser storage and resend missing chunks.";
      await refreshMissing(record);
    } finally {
      assemblingId = "";
    }
  }

  function mimeTypeFor(filename) {
    const ext = (filename.split(".").pop() || "").toLowerCase();
    const map = { jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", gif:"image/gif", webp:"image/webp", pdf:"application/pdf", zip:"application/zip", txt:"text/plain", csv:"text/csv", mp3:"audio/mpeg", mp4:"video/mp4", json:"application/json" };
    return map[ext] || "application/octet-stream";
  }

  async function saveReceivedFile() {
    if (!activeBlob || !activeTransfer) return;
    const file = new File([activeBlob], activeTransfer.filename, { type: activeBlob.type, lastModified: Date.now() });
    if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
      try { await navigator.share({ files: [file], title: activeTransfer.filename }); return; }
      catch (error) { if (error.name === "AbortError") return; }
    }
    const url = URL.createObjectURL(activeBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeTransfer.filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setNotice(transferStatus, "File is verified. The browser should now offer a download or file preview; use its Share/Save option if needed.", "good");
  }

  async function copyMissing() {
    const value = el("opt-missingList").value;
    if (!value) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
        setNotice(transferStatus, "Missing-chunk list copied. Enter it on the PC sender.", "good");
      } else {
        el("opt-missingList").focus();
        el("opt-missingList").select();
        setNotice(transferStatus, "Select the highlighted missing-chunk list and copy it manually.", "warn");
      }
    } catch (_) {
      el("opt-missingList").focus();
      el("opt-missingList").select();
      setNotice(transferStatus, "Clipboard access was blocked. Select the highlighted list and copy it manually.", "warn");
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && stream && !wakeLockSentinel) requestScreenWakeLock();
  });

  video.addEventListener("resize", () => {
    if (!stream || !video.videoWidth || !video.videoHeight) return;
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    scratch.width = video.videoWidth;
    scratch.height = video.videoHeight;
    resetCalibration();
  });

  startCameraButton.addEventListener("click", startCamera);
  stopCameraButton.addEventListener("click", stopCamera);
  resetCalibrationButton.addEventListener("click", resetCalibration);
  saveButton.addEventListener("click", saveReceivedFile);
  el("opt-copyMissing").addEventListener("click", copyMissing);

  if (window.isSecureContext) {
    el("opt-secureNotice").textContent = "Secure page ready. Camera access is local to this browser; file data is transferred only through the PC display and mobile camera.";
    el("opt-secureNotice").className = "notice good";
  } else {
    el("opt-secureNotice").textContent = "This page is not in a secure context. Safari/Chrome may block camera access. Open the GitHub Pages HTTPS address instead of the local HTML file.";
    el("opt-secureNotice").className = "notice error";
  }
  storageReady = initStorage().catch(() => {});

  window.stopOpticalCamera = stopCamera;
})();

