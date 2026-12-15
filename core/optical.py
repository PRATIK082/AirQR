"""Optical grid protocol (OptiTransfer v1) used for camera-to-screen transfers.

The screen shows a 96x64 monochrome cell grid (four asymmetric 6x6 corner
finder patterns plus 6000 data cells = 750 bytes). Each frame carries a
big-endian header, payload and CRC32. Pure standard library; no third-party
packages are required for encoding or decoding.
"""
from __future__ import annotations

import hashlib
import json
import os
import stat
import struct
import zlib
from dataclasses import dataclass
from typing import Iterable

VERSION = 1
GRID_COLS = 96
GRID_ROWS = 64
CELL_PIXELS = 8
FRAME_BYTES = 750
CHUNK_SIZE = 700
HEADER = struct.Struct(">4sBB8sIIHQHH")
HEADER_SIZE = HEADER.size  # 36
MAX_FRAME_PAYLOAD = FRAME_BYTES - HEADER_SIZE - 4  # 710
MAX_FILE_SIZE = 1024 * 1024 * 1024  # 1 GiB
MAX_CHUNKS = 0xFFFFFFFF
MAX_ROUND_ID = 0xFFFF
MAX_RESEND_CHUNKS = 50000

MAGIC = b"OTF1"
TYPE_META = 1
TYPE_DATA = 2
TYPE_END = 3
TYPE_FINISH = 4
VALID_TYPES = (TYPE_META, TYPE_DATA, TYPE_END, TYPE_FINISH)

FINDER_PATTERNS = (
    ("000000", "010100", "001101", "011000", "000101", "000000"),
    ("000000", "011000", "001010", "010111", "000001", "000000"),
    ("000000", "001011", "011000", "010010", "101000", "000000"),
    ("000000", "000110", "011001", "101000", "010100", "000000"),
)


def is_finder_cell(col: int, row: int) -> bool:
    return (
        (col < 6 and row < 6)
        or (col >= GRID_COLS - 6 and row < 6)
        or (col >= GRID_COLS - 6 and row >= GRID_ROWS - 6)
        or (col < 6 and row >= GRID_ROWS - 6)
    )


def finder_bit(col: int, row: int) -> int:
    """Return one of the four asymmetric 6x6 corner finder bits."""
    if col < 6 and row < 6:
        corner, local_col, local_row = 0, col, row
    elif col >= GRID_COLS - 6 and row < 6:
        corner, local_col, local_row = 1, col - (GRID_COLS - 6), row
    elif col >= GRID_COLS - 6 and row >= GRID_ROWS - 6:
        corner, local_col, local_row = 2, col - (GRID_COLS - 6), row - (GRID_ROWS - 6)
    elif col < 6 and row >= GRID_ROWS - 6:
        corner, local_col, local_row = 3, col, row - (GRID_ROWS - 6)
    else:
        raise ValueError("Requested finder bit outside a reserved corner marker")
    return int(FINDER_PATTERNS[corner][local_row][local_col])


@dataclass(frozen=True, slots=True)
class OpticalFrame:
    frame_type: int
    transfer_id: bytes
    sequence: int
    total_chunks: int
    file_size: int
    chunk_size: int
    round_id: int
    payload: bytes
    crc: int


def build_frame_bytes(
    frame_type: int,
    transfer_id: bytes,
    sequence: int,
    total_chunks: int,
    file_size: int,
    chunk_size: int,
    round_id: int,
    payload: bytes = b"",
) -> bytes:
    if len(transfer_id) != 8:
        raise ValueError("Transfer ID must be exactly 8 bytes")
    if frame_type not in VALID_TYPES:
        raise ValueError(f"Unknown frame type: {frame_type}")
    if len(payload) > MAX_FRAME_PAYLOAD:
        raise ValueError(f"Frame payload is too large ({len(payload)} bytes)")
    if not 0 <= file_size <= MAX_FILE_SIZE:
        raise ValueError("File size is outside protocol limits")
    if not 1 <= round_id <= MAX_ROUND_ID:
        raise ValueError("Round ID must be between 1 and 65535")
    if not 0 <= total_chunks <= MAX_CHUNKS:
        raise ValueError("Total chunk count is outside protocol limits")
    if frame_type == TYPE_DATA and not 1 <= sequence <= total_chunks:
        raise ValueError("DATA sequence must be inside 1..total_chunks")
    if frame_type != TYPE_DATA and sequence != 0:
        raise ValueError("Non-DATA frames must use sequence 0")
    header = HEADER.pack(
        MAGIC,
        VERSION,
        frame_type,
        transfer_id,
        sequence,
        total_chunks,
        len(payload),
        file_size,
        chunk_size,
        round_id,
    )
    body = header + payload
    encoded = body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
    if len(encoded) > FRAME_BYTES:
        raise ValueError("Encoded frame exceeds optical frame capacity")
    return encoded.ljust(FRAME_BYTES, b"\x00")


def parse_frame_bytes(data: bytes) -> OpticalFrame | None:
    """Validate and parse a 750-byte optical frame; return None if invalid."""
    if len(data) != FRAME_BYTES or data[:4] != MAGIC:
        return None
    (
        _magic,
        version,
        frame_type,
        transfer_id,
        sequence,
        total_chunks,
        payload_len,
        file_size,
        chunk_size,
        round_id,
    ) = HEADER.unpack_from(data, 0)
    if version != VERSION or frame_type not in VALID_TYPES:
        return None
    if payload_len > MAX_FRAME_PAYLOAD:
        return None
    body_len = HEADER_SIZE + payload_len
    expected_crc = struct.unpack_from(">I", data, body_len)[0]
    if zlib.crc32(data[:body_len]) & 0xFFFFFFFF != expected_crc:
        return None
    if round_id == 0 or chunk_size != CHUNK_SIZE or file_size > MAX_FILE_SIZE:
        return None
    expected_total = (file_size + chunk_size - 1) // chunk_size
    if expected_total != total_chunks:
        return None
    if frame_type == TYPE_DATA and not 1 <= sequence <= total_chunks:
        return None
    if frame_type != TYPE_DATA and sequence != 0:
        return None
    return OpticalFrame(
        frame_type=frame_type,
        transfer_id=transfer_id,
        sequence=sequence,
        total_chunks=total_chunks,
        file_size=file_size,
        chunk_size=chunk_size,
        round_id=round_id,
        payload=data[HEADER_SIZE:body_len],
        crc=expected_crc,
    )


def bytes_to_grid(frame: bytes) -> list[list[int]]:
    """Map a 750-byte frame to the 64x96 cell grid (1 = white, 0 = black)."""
    if len(frame) != FRAME_BYTES:
        raise ValueError("Optical frame must be exactly 750 bytes")
    grid = [[0] * GRID_COLS for _ in range(GRID_ROWS)]
    for row in range(GRID_ROWS):
        for col in range(GRID_COLS):
            if is_finder_cell(col, row):
                grid[row][col] = finder_bit(col, row)
    bit_index = 0
    for row in range(GRID_ROWS):
        for col in range(GRID_COLS):
            if is_finder_cell(col, row):
                continue
            byte_value = frame[bit_index >> 3]
            grid[row][col] = (byte_value >> (7 - (bit_index & 7))) & 1
            bit_index += 1
    if bit_index != FRAME_BYTES * 8:
        raise AssertionError("Optical cell capacity does not match frame size")
    return grid


def grid_to_bytes(grid: list[list[int]]) -> bytes:
    """Inverse of bytes_to_grid (ignores finder cells)."""
    if len(grid) != GRID_ROWS or any(len(row) != GRID_COLS for row in grid):
        raise ValueError("Grid must be 64 rows by 96 columns")
    out = bytearray(FRAME_BYTES)
    bit_index = 0
    for row in range(GRID_ROWS):
        for col in range(GRID_COLS):
            if is_finder_cell(col, row):
                continue
            if grid[row][col]:
                out[bit_index >> 3] |= 1 << (7 - (bit_index & 7))
            bit_index += 1
    return bytes(out)


def grid_to_ppm(grid: list[list[int]], scale: int = CELL_PIXELS) -> bytes:
    """Create a binary PPM image using only the standard library."""
    width = GRID_COLS * scale
    height = GRID_ROWS * scale
    header = f"P6\n{width} {height}\n255\n".encode("ascii")
    black = b"\x00\x00\x00" * scale
    white = b"\xff\xff\xff" * scale
    raw = bytearray()
    for row in grid:
        pixel_row = b"".join(white if bit else black for bit in row)
        raw.extend(pixel_row * scale)
    return header + bytes(raw)


def make_metadata(filename: str, sha256: str) -> bytes:
    payload = json.dumps(
        {"protocol": VERSION, "filename": filename, "sha256": sha256},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    if len(payload) > MAX_FRAME_PAYLOAD:
        raise ValueError("Filename metadata is too large for one optical frame")
    return payload


def parse_metadata(payload: bytes) -> dict:
    """Parse and validate META/END/FINISH metadata payload."""
    data = json.loads(payload.decode("utf-8"))
    if not isinstance(data, dict) or data.get("protocol") != VERSION:
        raise ValueError("Unsupported optical metadata protocol")
    filename = data.get("filename")
    sha256 = data.get("sha256")
    if not isinstance(filename, str) or not filename or len(filename) > 255 or "\x00" in filename:
        raise ValueError("Invalid filename in optical metadata")
    if not isinstance(sha256, str) or len(sha256) != 64 or any(c not in "0123456789abcdefABCDEF" for c in sha256):
        raise ValueError("Invalid SHA-256 in optical metadata")
    return {"protocol": VERSION, "filename": filename, "sha256": sha256.lower()}


def parse_sequence_input(raw: str, total_chunks: int) -> list[int] | range:
    """Parse the sender's resend input: 'all', 'check'/'end'/'meta', or ranges."""
    raw = raw.strip().lower()
    if raw == "all":
        return range(1, total_chunks + 1)
    if raw in ("check", "end", "meta"):
        return []
    parts = raw.replace(";", ",").replace(" ", ",").split(",")
    values: set[int] = set()
    for part in parts:
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            pieces = part.split("-")
            if len(pieces) != 2 or not pieces[0].isdigit() or not pieces[1].isdigit():
                raise ValueError(f"Invalid range: {part}")
            start, end = int(pieces[0]), int(pieces[1])
            if start > end:
                raise ValueError(f"Range start is greater than its end: {part}")
            if end - start + 1 > MAX_RESEND_CHUNKS:
                raise ValueError(f"A single resend request is limited to {MAX_RESEND_CHUNKS:,} chunks. Use smaller ranges.")
            values.update(range(start, end + 1))
        else:
            if not part.isdigit():
                raise ValueError(f"Invalid chunk number: {part}")
            values.add(int(part))
        if len(values) > MAX_RESEND_CHUNKS:
            raise ValueError(f"A resend round is limited to {MAX_RESEND_CHUNKS:,} chunks. Split the request into smaller rounds.")
    if not values:
        raise ValueError("No chunk numbers were entered.")
    invalid = [n for n in values if n < 1 or n > total_chunks]
    if invalid:
        raise ValueError(f"Chunk numbers must be between 1 and {total_chunks:,}. Invalid: {invalid[:10]}")
    return sorted(values)


def total_chunks_for(file_size: int) -> int:
    if file_size < 0 or file_size > MAX_FILE_SIZE:
        raise ValueError("File size is outside protocol limits")
    return (file_size + CHUNK_SIZE - 1) // CHUNK_SIZE


def read_chunk(handle, file_size: int, sequence: int) -> bytes:
    """Read one 1-based DATA chunk from an open binary file handle."""
    offset = (sequence - 1) * CHUNK_SIZE
    expected = min(CHUNK_SIZE, file_size - offset)
    if expected <= 0:
        raise ValueError(f"Chunk {sequence} is outside the file")
    handle.seek(offset)
    payload = handle.read(expected)
    if len(payload) != expected:
        raise RuntimeError(f"Could not read chunk {sequence}; source file may have changed or become unavailable.")
    return payload


def frame_plan_for_sequences(sequences: Iterable[int] | range) -> list[int]:
    return list(sequences)


def _stat_identity(st: os.stat_result) -> tuple[int, int, int]:
    return st.st_size, st.st_mtime_ns, st.st_ino


def prepare_optical_source(path: str) -> dict:
    """Validate a source file and hash it (standard library only)."""
    st_before = os.stat(path)
    if not stat.S_ISREG(st_before.st_mode):
        raise ValueError("Optical mode supports a single regular file")
    if st_before.st_size > MAX_FILE_SIZE:
        raise ValueError("File is larger than the 1 GiB optical protocol limit")
    filename = os.path.basename(path)
    if not filename or len(filename) > 255 or "\x00" in filename:
        raise ValueError("Invalid source filename for optical transfer")
    digest = hashlib.sha256()
    size = 0
    with open(path, "rb") as handle:
        while True:
            block = handle.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
            size += len(block)
    st_after = os.stat(path)
    if _stat_identity(st_before) != _stat_identity(st_after) or size != st_after.st_size:
        raise RuntimeError("Source file changed while it was being hashed")
    sha256 = digest.hexdigest()
    return {
        "path": path,
        "filename": filename,
        "size": size,
        "sha256": sha256,
        "total_chunks": total_chunks_for(size),
        "metadata": make_metadata(filename, sha256),
    }


def build_round_frames(source: dict, transfer_id: bytes, round_id: int,
                       sequences: Iterable[int] = ()) -> list[bytes]:
    """Build META + requested DATA + END frame bytes for one resend round."""
    file_size = source["size"]
    total = source["total_chunks"]
    meta = source["metadata"]
    frames = [
        build_frame_bytes(
            TYPE_META, transfer_id, 0, total, file_size, CHUNK_SIZE, round_id, meta
        )
    ]
    ordered = sorted(set(int(seq) for seq in sequences))
    with open(source["path"], "rb") as handle:
        for sequence in ordered:
            if not 1 <= sequence <= total:
                raise ValueError(f"Chunk {sequence} is outside 1..{total}")
            payload = read_chunk(handle, file_size, sequence)
            frames.append(
                build_frame_bytes(
                    TYPE_DATA, transfer_id, sequence, total, file_size,
                    CHUNK_SIZE, round_id, payload
                )
            )
    st_after = os.stat(source["path"])
    if st_after.st_size != file_size:
        raise RuntimeError("Source file changed while frames were being built")
    frames.append(
        build_frame_bytes(
            TYPE_END, transfer_id, 0, total, file_size, CHUNK_SIZE, round_id, meta
        )
    )
    return frames


def finish_frame(source: dict, transfer_id: bytes, round_id: int) -> bytes:
    return build_frame_bytes(
        TYPE_FINISH, transfer_id, 0, source["total_chunks"],
        source["size"], CHUNK_SIZE, round_id, source["metadata"]
    )
