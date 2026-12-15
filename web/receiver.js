// AirQR Web Receiver (QR mode) — uses shared crc32/b64ToBytes from common.js
(() => {
  'use strict';

  const video = document.getElementById('video');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const log = (m) => {
    const p = document.getElementById('status');
    if (p) p.textContent = m;
  };

  const FLAG_MANIFEST = 8;
  const FLAG_DONE = 16;

  let detector = null;
  let scanning = false;
  let transferId = null;
  let manifest = null;
  let files = {};
  let done = false;
  let manifestChunks = {};
  let manifestTotal = 0;
  let finalized = false;
  let finalizing = false;

  function readU16(dv, off) { return dv.getUint16(off, true); }
  function readU32(dv, off) { return dv.getUint32(off, true); }
  function readU64(dv, off) { return Number(dv.getBigUint64(off, true)); }

  function parsePacket(text) {
    let raw;
    try { raw = b64ToBytes(text.trim()); } catch (e) { return null; }
    if (raw.length < 30) return null;
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (String.fromCharCode(raw[0], raw[1]) !== 'AQ') return null;
    const version = raw[2];
    const transferIdHex = bytesToHex(raw.subarray(3, 11));
    const fileId = readU32(dv, 11);
    const totalChunks = readU32(dv, 15);
    const chunkIndex = readU32(dv, 19);
    const payloadLen = readU16(dv, 23);
    const crc = readU32(dv, 25);
    const flags = raw[29];
    if (30 + payloadLen > raw.length) return null;
    const payload = raw.slice(30, 30 + payloadLen);
    if (crc32(payload) !== crc) return null;
    return { version, transferId: transferIdHex, fileId, totalChunks, chunkIndex, payload, flags };
  }

  function parseManifest(bytes) {
    let off = 0;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tid = bytes.slice(off, off + 8); off += 8;
    const nlen = dv.getUint16(off, true); off += 2;
    const sender = new TextDecoder().decode(bytes.slice(off, off + nlen)); off += nlen;
    const salt = bytes.slice(off, off + 16); off += 16;
    const parityCount = bytes[off]; off += 1;
    const chunkSize = dv.getUint32(off, true); off += 4;
    const fileCount = dv.getUint32(off, true); off += 4;
    const files = [];
    for (let i = 0; i < fileCount; i++) {
      const nl = dv.getUint16(off, true); off += 2;
      const name = new TextDecoder().decode(bytes.slice(off, off + nl)); off += nl;
      const size = readU64(dv, off); off += 8;
      const csize = readU64(dv, off); off += 8;
      const sha = bytesToHex(bytes.subarray(off, off + 32)); off += 32;
      const ml = dv.getUint16(off, true); off += 2;
      const mime = new TextDecoder().decode(bytes.slice(off, off + ml)); off += ml;
      const chunks = dv.getUint32(off, true); off += 4;
      const cm = bytes[off]; off += 1;
      const enc = bytes[off]; off += 1;
      off += 1; // reserved
      const mtime = readU64(dv, off); off += 8;
      const order = dv.getUint32(off, true); off += 4;
      files.push({ name, size, compressedSize: csize, sha256: sha, mime, chunks,
        compression: cm, encrypted: !!enc, mtime, order });
    }
    return { transferId: tid, sender, salt, parityCount, chunkSize, files };
  }

  function assembleChunks(chunks, total) {
    let len = 0;
    for (let i = 0; i < total; i++) {
      if (!chunks[i]) return null;
      len += chunks[i].length;
    }
    const out = new Uint8Array(len);
    let off = 0;
    for (let i = 0; i < total; i++) {
      out.set(chunks[i], off);
      off += chunks[i].length;
    }
    return out;
  }

  function resetState() {
    transferId = null;
    manifest = null;
    files = {};
    done = false;
    manifestChunks = {};
    manifestTotal = 0;
    finalized = false;
    finalizing = false;
    const stats = document.getElementById('recvStats');
    if (stats) stats.textContent = 'No transfer yet.';
    const bar = document.getElementById('recvBar');
    if (bar) bar.style.width = '0%';
  }

  function setProgress(message) {
    log(message);
    const stats = document.getElementById('recvStats');
    if (!stats || !manifest) return;
    let have = 0;
    let total = 0;
    for (const f of manifest.files) {
      const fd = files[f.order];
      have += fd ? Object.keys(fd.chunks).length : 0;
      total += f.chunks;
    }
    stats.textContent = `Transfer ${transferId.slice(0, 8)}… | ${manifest.files.length} file(s) | chunks ${have}/${total}`;
    const bar = document.getElementById('recvBar');
    if (bar) bar.style.width = (total ? Math.round(have / total * 100) : 0) + '%';
  }

  async function finishFile(fd) {
    const info = fd.info;
    if (info.encrypted) return { ok: false, reason: 'encrypted transfer (use native/desktop receiver)' };
    if (info.compression !== 0) return { ok: false, reason: 'compressed transfer (use --web on sender)' };
    const chunks = [];
    for (let i = 0; i < fd.dataCount; i++) chunks[i] = fd.chunks[i];
    const data = assembleChunks(chunks, fd.dataCount);
    if (!data) return { ok: false, reason: 'incomplete' };
    if (data.length < info.size) return { ok: false, reason: 'size mismatch' };
    const body = data.slice(0, info.size);
    const digest = await crypto.subtle.digest('SHA-256', body);
    const actual = bytesToHex(new Uint8Array(digest));
    if (info.sha256 && actual !== info.sha256.toLowerCase()) {
      return { ok: false, reason: 'SHA-256 mismatch' };
    }
    const blob = new Blob([body], { type: info.mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = info.name.split('/').pop() || 'received_file.bin';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { ok: true };
  }

  async function finalize() {
    if (!manifest || finalized || finalizing) return;
    finalizing = true;
    try {
      for (const fid of Object.keys(files)) {
        const fd = files[fid];
        if (Object.keys(fd.chunks).length < fd.dataCount) continue;
        const result = await finishFile(fd);
        if (result.ok) log('Saved ' + fd.info.name);
        else log('File ' + fd.info.name + ' not saved: ' + result.reason);
      }
      finalized = true;
    } finally {
      finalizing = false;
    }
  }

  function handleQR(text) {
    const pkt = parsePacket(text);
    if (!pkt) return;
    if (transferId === null) transferId = pkt.transferId;
    if (pkt.transferId !== transferId) return;

    if (pkt.flags & FLAG_MANIFEST) {
      manifestChunks[pkt.chunkIndex] = pkt.payload;
      manifestTotal = pkt.totalChunks;
      const have = Object.keys(manifestChunks).length;
      log('Manifest ' + have + '/' + manifestTotal);
      if (!manifest && have === manifestTotal) {
        const chunks = [];
        for (let i = 0; i < manifestTotal; i++) chunks[i] = manifestChunks[i];
        const bytes = assembleChunks(chunks, manifestTotal);
        if (!bytes) return;
        transferId = bytesToHex(bytes.subarray(0, 8));
        manifest = parseManifest(bytes);
        log('Manifest received: ' + manifest.files.length + ' files');
        for (const f of manifest.files) {
          files[f.order] = { info: f, chunks: {}, dataCount: f.chunks };
        }
        setProgress('Receiving data...');
      }
      return;
    }

    if (pkt.flags & FLAG_DONE) {
      done = true;
      log('Done received');
      finalize();
      return;
    }

    const fid = pkt.fileId;
    const fd = files[fid];
    if (!fd) return;
    if (pkt.chunkIndex >= fd.dataCount) return; // parity/FEC chunk ignored by web receiver
    if (!fd.chunks[pkt.chunkIndex]) {
      fd.chunks[pkt.chunkIndex] = pkt.payload;
      setProgress('File ' + fid + ': ' + Object.keys(fd.chunks).length + '/' + fd.dataCount);
    }
    if (done && manifest.files.every((f) => {
      const entry = files[f.order];
      return entry && Object.keys(entry.chunks).length >= entry.dataCount;
    })) {
      finalize();
    }
  }

  async function scanLoop() {
    while (scanning) {
      try {
        const codes = await detector.detect(video);
        for (const c of codes) handleQR(c.rawValue);
      } catch (e) { /* transient detector errors */ }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async function scanLoopJsQR() {
    while (scanning) {
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height);
        if (code) handleQR(code.data);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      log('Camera blocked: this page is not a secure context. Use HTTPS (python framework/run.py --https, or GitHub Pages) or enable the Chrome insecure-origin flag for this LAN origin.');
      return;
    }
    resetState();
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
      } catch (e) {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
      }
      video.srcObject = stream;
      await video.play();
      if ('BarcodeDetector' in window) {
        detector = new BarcodeDetector({ formats: ['qr_code'] });
        scanning = true;
        scanLoop();
        log('Scanning (BarcodeDetector)...');
      } else if (typeof jsQR !== 'undefined') {
        scanning = true;
        scanLoopJsQR();
        log('Scanning (jsQR fallback)...');
      } else {
        log('No QR decoder available.');
      }
    } catch (e) {
      const name = (e && e.name) || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        log('Camera error: permission denied or insecure origin. (' + (e.message || name) + ')');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        try {
          const s2 = await navigator.mediaDevices.getUserMedia({ video: true });
          video.srcObject = s2;
          await video.play();
          scanning = true;
          if ('BarcodeDetector' in window) {
            detector = new BarcodeDetector({ formats: ['qr_code'] });
            scanLoop();
          } else {
            scanLoopJsQR();
          }
        } catch (e2) {
          log('Camera error: ' + (e2.message || e2));
        }
      } else {
        log('Camera error: ' + (e.message || e));
      }
    }
  }

  function stopReceiver() {
    const wasActive = scanning || !!video.srcObject;
    scanning = false;
    detector = null;
    if (video.srcObject) {
      for (const track of video.srcObject.getTracks()) track.stop();
      video.srcObject = null;
    }
    if (wasActive) log('Stopped');
  }

  window.stopReceiver = stopReceiver;
  document.getElementById('start').addEventListener('click', startCamera);
  document.getElementById('stopRecv').addEventListener('click', stopReceiver);
})();
