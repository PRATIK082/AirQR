import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import pytest

from core import optical as O


def test_frame_roundtrip_meta_and_data():
    tid = b"12345678"
    payload = O.make_metadata("hello.txt", "a" * 64)
    frame = O.build_frame_bytes(O.TYPE_META, tid, 0, 3, 1500, O.CHUNK_SIZE, 1, payload)
    assert len(frame) == O.FRAME_BYTES
    parsed = O.parse_frame_bytes(frame)
    assert parsed is not None
    assert parsed.frame_type == O.TYPE_META
    assert parsed.payload == payload
    assert parsed.total_chunks == 3
    data = O.build_frame_bytes(O.TYPE_DATA, tid, 2, 3, 1500, O.CHUNK_SIZE, 1, b"x" * 700)
    parsed_data = O.parse_frame_bytes(data)
    assert parsed_data is not None
    assert parsed_data.sequence == 2
    assert parsed_data.payload == b"x" * 700


def test_grid_roundtrip_and_finder_cells():
    tid = os.urandom(8)
    frame = O.build_frame_bytes(O.TYPE_DATA, tid, 1, 1, 10, O.CHUNK_SIZE, 2, b"0123456789")
    grid = O.bytes_to_grid(frame)
    assert len(grid) == O.GRID_ROWS and len(grid[0]) == O.GRID_COLS
    assert O.grid_to_bytes(grid) == frame
    for c in range(6):
        for r in range(6):
            assert grid[r][c] == O.finder_bit(c, r)
    assert O.grid_to_ppm(grid, scale=1).startswith(b"P6\n96 64\n255\n")


def test_crc_and_validation_rejections():
    tid = b"abcdefgh"
    good = O.build_frame_bytes(O.TYPE_META, tid, 0, 1, 100, O.CHUNK_SIZE, 1, b"{}")
    corrupt = bytearray(good)
    corrupt[40] ^= 0xFF
    assert O.parse_frame_bytes(bytes(corrupt)) is None
    bad = bytearray(good)
    bad[34:36] = b"\x00\x00"  # round_id = 0
    # recompute CRC so only semantic validation rejects it
    body = bytes(bad[:40])
    crc = O.zlib.crc32(body) & 0xFFFFFFFF
    bad[40:44] = crc.to_bytes(4, "big")
    assert O.parse_frame_bytes(bytes(bad)) is None
    with pytest.raises(ValueError):
        O.build_frame_bytes(O.TYPE_DATA, tid, 0, 1, 100, O.CHUNK_SIZE, 1, b"")
    with pytest.raises(ValueError):
        O.build_frame_bytes(O.TYPE_META, tid, 0, 1, 100, O.CHUNK_SIZE, 1, b"x" * (O.MAX_FRAME_PAYLOAD + 1))


def test_metadata_and_resend_parser():
    meta = O.make_metadata("file.bin", "AB" * 32)
    parsed = O.parse_metadata(meta)
    assert parsed["filename"] == "file.bin"
    assert parsed["sha256"] == "ab" * 32
    with pytest.raises(ValueError):
        O.parse_metadata(b'{"protocol":2}')
    with pytest.raises(ValueError):
        O.parse_metadata(b'{"protocol":1,"filename":"x","sha256":"bad"}')
    assert O.parse_sequence_input("all", 5) == range(1, 6)
    assert O.parse_sequence_input("check", 5) == []
    assert O.parse_sequence_input("4, 6, 9-10", 10) == [4, 6, 9, 10]
    with pytest.raises(ValueError):
        O.parse_sequence_input("0", 5)
    with pytest.raises(ValueError):
        O.parse_sequence_input("6", 5)


def test_prepare_source_and_round_plan(tmp_path):
    src = tmp_path / "sample.bin"
    data = bytes(range(256)) * 6  # 1536 bytes -> 3 chunks
    src.write_bytes(data)
    info = O.prepare_optical_source(str(src))
    assert info["filename"] == "sample.bin"
    assert info["size"] == len(data)
    assert info["total_chunks"] == 3
    assert info["sha256"] == __import__("hashlib").sha256(data).hexdigest()
    assert O.parse_metadata(info["metadata"])["filename"] == "sample.bin"

    tid = b"round123"
    frames = O.build_round_frames(info, tid, 7, [1, 3])
    kinds = [O.parse_frame_bytes(f).frame_type for f in frames]
    assert kinds == [O.TYPE_META, O.TYPE_DATA, O.TYPE_DATA, O.TYPE_END]
    seqs = [O.parse_frame_bytes(f).sequence for f in frames]
    assert seqs == [0, 1, 3, 0]
    assert all(O.parse_frame_bytes(f).round_id == 7 for f in frames)
    fin = O.parse_frame_bytes(O.finish_frame(info, tid, 8))
    assert fin.frame_type == O.TYPE_FINISH and fin.round_id == 8
    with pytest.raises(ValueError):
        O.build_round_frames(info, tid, 7, [4])


def test_receiver_safe_output_path(tmp_path):
    from receiver import safe_output_path
    dest = tmp_path / "out"
    dest.mkdir()
    assert safe_output_path(str(dest), "a/b.txt") == str((dest / "a" / "b.txt").resolve())
    assert safe_output_path(str(dest), "../escape.txt") is None
    assert safe_output_path(str(dest), "..") is None
    assert safe_output_path(str(dest), "") is None
    (tmp_path / "outside.txt").write_text("x")
    assert safe_output_path(str(dest), "../outside.txt") is None
