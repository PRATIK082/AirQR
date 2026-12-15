# AirQR Protocols

AirQR supports two independent optical transfer protocols:

1. **AQ QR protocol** — compact binary packet carried in a standard QR code (base64 text).
   Used by the Python CLI, web QR receiver/sender, and native Android/iOS apps.
2. **OTF1 optical-grid protocol** — dense 96×64 monochrome cell grid displayed on screen and
   received by the web **Optical** tab using camera calibration and finder tracking.

## 1. AQ QR protocol

Every QR payload is base64 of a binary packet with a little-endian 30-byte header followed by
raw payload bytes:

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 2 | magic | `AQ` (`0x41 0x51`) |
| 2 | 1 | version | `1` |
| 3 | 8 | transfer_id | random 8 bytes |
| 11 | 4 | file_id | uint32 LE; data/parity packets use the manifest file order (0-based); `0xFFFFFFFF` only for manifest packets; DONE uses 0 |
| 15 | 4 | total_chunks | uint32 LE |
| 19 | 4 | chunk_index | uint32 LE (0-based) |
| 23 | 2 | payload_len | uint16 LE |
| 25 | 4 | crc32 | uint32 LE, CRC32 of payload |
| 29 | 1 | flags | bitmask |
| 30 | N | payload | `payload_len` bytes |

Flags: `COMPRESSED=1`, `ENCRYPTED=2`, `FINAL=4` (last chunk of a file),
`MANIFEST=8`, `DONE=16`, `ACK=32`, `PARITY=64`.

### Manifest

The manifest is chunked and transmitted first in packets with `MANIFEST` flag and
`file_id=0xFFFFFFFF`. Reassembled bytes use a compact little-endian binary format:

- transfer id (8 bytes)
- sender label (uint16 length + UTF-8 bytes)
- salt (16 bytes)
- parity_count (uint8), chunk_size (uint32)
- file_count (uint32)
- per file: name (uint16 + UTF-8), size (uint64), compressed_size (uint64), SHA-256 (32 raw
  bytes), MIME (uint16 + UTF-8), chunk count (uint32), compression method (uint8), encrypted
  flag (uint8), reserved (uint8), mtime (uint64), order (uint32)

Data and parity packets must use the same `file_id` as the manifest file's `order` field (0-based, `0..N-1`).

### Data, integrity, encryption, FEC

- Files are chunked into payloads (default chunk size adapts between 800–1000 bytes; web mode
  disables compression/encryption).
- Each frame payload is CRC32-checked; the whole file is SHA-256 verified before saving.
- Optional Zstandard compression (skips already-compressed media/extensions).
- Optional AES-256-GCM encryption with Argon2id key derivation; nonce derived from transfer id,
  file id, and chunk index.
- Optional Reed-Solomon parity chunks for erasure recovery; ACK-based PC↔PC mode performs up to
  3 recovery/NAK rounds for missing chunks.
- Broadcast/web mode loops frames without ACKs; receivers ignore duplicates.

### Output safety

Receiver paths are resolved with `realpath` + `commonpath` checks against the destination
directory. Paths that escape the destination are rejected.

## 2. OTF1 optical-grid protocol (OptiTransfer)

Implemented by `core/optical.py` (sender codec), `qr_utils.OpticalDisplay`, and `web/optical.js`.

### Frame layout

- Grid: **96 columns × 64 rows**, monochrome cells (1 = white, 0 = black).
- Four 6×6 asymmetric finder patterns occupy the corners (TL, TR, BR, BL); remaining 6000 cells
  carry bits MSB-first row-major: **750 bytes/frame**.
- Header (36 bytes, big-endian `>4sBB8sIIHQHH`):

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `OTF1` |
| 4 | 1 | version `1` |
| 5 | 1 | frame type |
| 6 | 8 | transfer_id |
| 14 | 4 | sequence (uint32) |
| 18 | 4 | total_chunks (uint32) |
| 22 | 2 | payload_len (uint16, max 710) |
| 24 | 8 | file_size (uint64, max 1 GiB) |
| 32 | 2 | chunk_size (uint16, fixed 700) |
| 34 | 2 | round_id (uint16, non-zero) |

- Payload immediately follows header (max 710 bytes); 4-byte big-endian CRC32 of header+payload
  follows; frame is zero-padded to 750 bytes.
- Frame types: `META=1`, `DATA=2`, `END=3`, `FINISH=4`.

### Transfer rounds

Each round id starts with `META` (sequence 0, JSON metadata `{protocol: 1, filename, sha256}`),
then requested `DATA` chunks (1-based sequence), then `END` (sequence 0, metadata repeated).
`FINISH` signals the sender is done. A resend round increments `round_id` and repeats META,
selected missing DATA chunks (or none for `check`/`end`/`meta`, or all), and END. Receiver
missing-chunk syntax accepted by sender: `all`, `check`/`end`/`meta`, or comma/range list such
as `4,6,9-12` (max 50,000 chunks per round).

### Web receiver processing

- Manual four-corner calibration maps the 96×64 grid to camera pixels via homography.
- Per-frame finder tracking corrects small movements using asymmetric corner markers.
- Each cell is sampled at 5 offsets, thresholded with Otsu, and decoded only when two consecutive
  identical CRC-valid frames are observed.
- Chunks persist in IndexedDB (`OptiTransferOfflineStore`) with in-memory fallback; conflicting
  duplicate chunks are rejected.
- Assembled file is hashed with Web Crypto SHA-256 (`crypto.subtle.digest`) and compared with
  metadata before save/share; filenames are sanitized to prevent traversal.
