// AirQR Web Sender (mobile/PC browser) - web-compatible (uncompressed, no encryption/FEC)
let sending = false;

function u32(arr, v) { arr.push(v & 0xff, (v>>>8)&0xff, (v>>>16)&0xff, (v>>>24)&0xff); }
function u64(arr, v) {
  const n = BigInt(v);
  for (let i=0;i<8;i++) arr.push(Number((n >> BigInt(i*8)) & 0xffn));
}
function pushBytes(arr, bytes) { for (const b of bytes) arr.push(b); }

function chunkBytes(u8, size) {
  const out = [];
  for (let i=0;i<u8.length;i+=size) out.push(u8.slice(i, i+size));
  if (out.length===0) out.push(new Uint8Array(0));
  return out;
}

function getSenderParams() {
  const chunkSize = Math.min(2000, Math.max(200, parseInt(document.getElementById('chunkSize').value) || 800));
  const frameMs = Math.min(3000, Math.max(500, parseInt(document.getElementById('frameInterval').value) || 1200));
  const qrSize = Math.min(480, Math.max(180, parseInt(document.getElementById('qrSize').value) || 280));
  return { chunkSize, frameMs, qrSize, parity: 0 };
}

function encodePacket(pkt) {
  const buf = new ArrayBuffer(30 + pkt.payload.length);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8[0]=65; u8[1]=81;
  u8[2]=1;
  for (let i=0;i<8;i++) u8[3+i]=parseInt(pkt.transferId.substr(i*2,2),16);
  dv.setUint32(11, pkt.fileId, true);
  dv.setUint32(15, pkt.totalChunks, true);
  dv.setUint32(19, pkt.chunkIndex, true);
  dv.setUint16(23, pkt.payload.length, true);
  dv.setUint32(25, crc32(pkt.payload), true);
  u8[29]=pkt.flags;
  u8.set(pkt.payload, 30);
  let s = '';
  for (let i=0;i<u8.length;i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}

async function buildManifestBytes(transferId, files, chunkSize) {
  const parts = [];
  for (let i=0;i<8;i++) parts.push(parseInt(transferId.substr(i*2,2),16));
  const sender = "AirQR Web";
  const sb = new TextEncoder().encode(sender);
  parts.push(sb.length & 0xff, (sb.length>>8)&0xff);
  pushBytes(parts, sb);
  for (let i=0;i<16;i++) parts.push(0);
  parts.push(0); // parity
  u32(parts, chunkSize); // chunk size
  u32(parts, files.length);
  for (let fi=0; fi<files.length; fi++) {
    const f = files[fi];
    const name = new TextEncoder().encode(f.name);
    parts.push(name.length & 0xff, (name.length>>8)&0xff);
    pushBytes(parts, name);
    u64(parts, f.size);
    u64(parts, f.compressedSize);
    for (let i=0;i<32;i++) parts.push(parseInt(f.sha256.substr(i*2,2),16));
    const mime = new TextEncoder().encode(f.mime);
    parts.push(mime.length & 0xff, (mime.length>>8)&0xff);
    pushBytes(parts, mime);
    u32(parts, f.chunks);
    parts.push(0,0,0); // compression, encrypted, reserved
    u64(parts, f.mtime);
    u32(parts, fi);
  }
  return new Uint8Array(parts);
}

function updateSendPreview() {
  const input = document.getElementById('fileInput');
  const stats = document.getElementById('sendStats');
  if (!input.files.length) { stats.textContent = 'Select files to preview chunks.'; return; }
  const { chunkSize, frameMs } = getSenderParams();
  let totalBytes = 0, totalChunks = 0;
  const lines = [];
  for (const f of input.files) {
    const n = Math.max(1, Math.ceil(f.size / chunkSize));
    totalBytes += f.size;
    totalChunks += n;
    lines.push(`${f.name}: ${f.size} bytes -> ${n} chunks`);
  }
  const manifestFrames = 1;
  const totalFrames = totalChunks + manifestFrames + 1; // +done
  const estSec = Math.round(totalFrames * frameMs / 1000);
  stats.textContent = lines.join('\n') +
    `\nChunk size: ${chunkSize} bytes | Frame: ${frameMs} ms` +
    `\nTotal frames: ${totalFrames} (data ${totalChunks} + manifest ${manifestFrames} + done 1)` +
    `\nEst. loop time: ~${estSec}s`;
}

async function startSend() {
  const input = document.getElementById('fileInput');
  if (!input.files.length) { document.getElementById('sendStatus').textContent = 'No file selected'; return; }
  sending = true;
  const { chunkSize, frameMs, qrSize } = getSenderParams();
  const fileObjs = [];
  for (const file of input.files) {
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    const chunks = chunkBytes(u8, chunkSize);
    const shaBuf = await crypto.subtle.digest('SHA-256', u8);
    const shaHex = bytesToHex(new Uint8Array(shaBuf));
    fileObjs.push({ name: file.name, size: file.size, mime: file.type || 'application/octet-stream',
      chunks: chunks.length, compressedSize: u8.length, mtime: Math.floor(file.lastModified/1000),
      sha256: shaHex, data: chunks });
  }
  const tidBytes = crypto.getRandomValues(new Uint8Array(8));
  const transferId = bytesToHex(tidBytes);
  if (!sending) return;
  const manifestBytes = await buildManifestBytes(transferId, fileObjs, chunkSize);
  const manifestChunks = chunkBytes(manifestBytes, chunkSize);
  const packets = [];
  manifestChunks.forEach((mc, i) => {
    packets.push({ transferId, fileId: 0xFFFFFFFF, totalChunks: manifestChunks.length, chunkIndex: i, payload: mc, flags: 8 });
  });
  fileObjs.forEach((f, fi) => {
    const fid = fi+1;
    const dc = f.data.length;
    f.data.forEach((chunk, ci) => {
      let flags = 0;
      if (ci === dc-1) flags |= 4;
      packets.push({ transferId, fileId: fid, totalChunks: dc, chunkIndex: ci, payload: chunk, flags });
    });
  });
  packets.push({ transferId, fileId: 0, totalChunks: 0, chunkIndex: 0, payload: new Uint8Array(0), flags: 16 });

  const qrDiv = document.getElementById('qr');
  const bar = document.getElementById('sendBar');
  let idx = 0;
  const status = document.getElementById('sendStatus');
  const stats = document.getElementById('sendStats');
  while (sending) {
    const p = packets[idx % packets.length];
    const b64 = encodePacket(p);
    qrDiv.innerHTML = '';
    try { new QRCode(qrDiv, { text: b64, width: qrSize, height: qrSize }); } catch(e) {}
    const pct = Math.round(((idx % packets.length) + 1) / packets.length * 100);
    status.textContent = `Frame ${idx % packets.length + 1}/${packets.length} (${pct}%, looping)`;
    if (bar) bar.style.width = pct + '%';
    stats.textContent = `Transfer ${transferId.slice(0,8)}… | chunk ${chunkSize}B | frame ${frameMs}ms | QR ${qrSize}px | total ${packets.length} frames`;
    const liveFrameMs = getSenderParams().frameMs;
    const liveQr = getSenderParams().qrSize;
    await new Promise(r => setTimeout(r, liveFrameMs));
    idx++;
  }
}

function stopSend() { sending = false; }

document.getElementById('startSend').addEventListener('click', () => { if (!sending) startSend(); });
document.getElementById('stopSend').addEventListener('click', stopSend);
document.getElementById('fileInput').addEventListener('change', updateSendPreview);
document.getElementById('chunkSize').addEventListener('input', updateSendPreview);
document.getElementById('frameInterval').addEventListener('input', updateSendPreview);

// tab switching
const TAB_PANELS = {
  recv: { tab: 'tabRecv', panel: 'recvPanel' },
  optical: { tab: 'tabOptical', panel: 'opticalPanel' },
  send: { tab: 'tabSend', panel: 'sendPanel' }
};

function showTab(name) {
  if (!TAB_PANELS[name]) return;
  for (const [key, cfg] of Object.entries(TAB_PANELS)) {
    document.getElementById(cfg.panel).style.display = (key === name) ? '' : 'none';
    document.getElementById(cfg.tab).classList.toggle('active', key === name);
  }
  // Stop any camera or sender running in the panel being left.
  if (name !== 'recv' && typeof window.stopReceiver === 'function') window.stopReceiver();
  if (name !== 'optical' && typeof window.stopOpticalCamera === 'function') window.stopOpticalCamera();
  if (name !== 'send') sending = false;
}

for (const [key, cfg] of Object.entries(TAB_PANELS)) {
  const tab = document.getElementById(cfg.tab);
  if (tab) tab.addEventListener('click', () => showTab(key));
}
