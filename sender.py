"""Sender: read files, encode as binary QR stream, handle ACKs."""
import os
import sys
import time
import argparse
import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core.protocol import (Packet, FLAG_COMPRESSED, FLAG_ENCRYPTED, FLAG_FINAL,
                           FLAG_MANIFEST, FLAG_DONE, FLAG_PARITY, FLAG_ACK,
                           parse_ack)
from core.manifest import collect_files, build_manifest, guess_mime
from core.chunker import chunk_bytes
from core.integrity import sha256_file
from core.adaptive import choose_chunk_size

# NOTE: heavy optional deps (zstandard, argon2/cryptography, reedsolo, cv2)
# are imported lazily so `airqr send --web --broadcast --help` works
# without full `pip install .`. Mobile path only needs opencv+qrcode.

MAX_RETRIES = 3
ACK_TIMEOUT = 2.0
MANIFEST_CHUNK = 800
PARITY_COUNT = 2
RETRY_ROUNDS = 3


def is_ack_transfer(s, transfer_id):
    try:
        p = Packet.from_qr(s)
        return bool(p.flags & FLAG_ACK) and p.transfer_id == transfer_id
    except Exception:
        return False


def send_transfer(source, passphrase=None, display_mode="image", camera_id=0, web_mode=False, broadcast=False,
                  chunk_size_override=0, parity_override=None, frame_interval=1.2, manifest_chunk=800,
                  qr_scale=0.90):
    files = collect_files(source)
    if not files:
        print("No files found.")
        return

    # Prepare per-file data
    file_meta = []  # list of dicts
    file_plain_chunks = []  # list of list[bytes] (compressed, pre-encryption)
    file_compressed = []  # bool
    for f in files:
        raw = open(f["path"], "rb").read()
        f["mime"] = guess_mime(f["path"])
        if web_mode:
            comp = False
        else:
            try:
                from core.compression import should_compress, compress
            except ModuleNotFoundError as e:
                print(f"Missing dependency for compression: {e.name}.")
                print("Install all features with:  pip install .   (or pip install -r requirements.txt)")
                print("Or use web-compatible mobile mode which needs no extra deps:")
                print("  airqr send ./folder --web --broadcast")
                return
            comp = should_compress(f["path"], f["mime"])
        if comp:
            data = compress(raw)
        else:
            data = raw
        if chunk_size_override and chunk_size_override > 0:
            chunk_size = int(chunk_size_override)
        else:
            chunk_size = choose_chunk_size(len(raw), f["mime"])
        chunks = chunk_bytes(data, chunk_size)
        file_plain_chunks.append(chunks)
        file_compressed.append(comp)
        file_meta.append({
            "path": f["path"], "rel": f["rel"], "size": f["size"],
            "mtime": f["mtime"], "mime": f["mime"],
            "chunks": len(chunks), "compressed_size": len(data),
            "compression": 1 if comp else 0,
        })

    transfer_id = os.urandom(8)
    if web_mode:
        passphrase = None
    encrypted = (not web_mode) and bool(passphrase)
    salt = transfer_id if encrypted else b"\x00" * 16
    if encrypted:
        try:
            from core.crypto import derive_key
        except ModuleNotFoundError as e:
            print(f"Missing dependency for encryption: {e.name}.")
            print("Install with: pip install .   (needs argon2-cffi + cryptography)")
            return
        key = derive_key(passphrase, salt)
    else:
        key = None
    if parity_override is not None:
        parity_count = int(parity_override)
    else:
        parity_count = 0 if web_mode else PARITY_COUNT
    if parity_count > 0:
        try:
            from core.recovery import rs_encode_chunks
        except ModuleNotFoundError as e:
            print(f"Missing dependency for FEC: {e.name}. Install with: pip install .")
            print("Falling back to parity=0 (no FEC).")
            parity_count = 0
            rs_encode_chunks = None
    else:
        rs_encode_chunks = None

    sha256s = [sha256_file(f["path"]) for f in files]
    comp_methods = [1 if c else 0 for c in file_compressed]
    if chunk_size_override and chunk_size_override > 0:
        chunk_size_global = int(chunk_size_override)
    else:
        chunk_size_global = 900
    manifest_bytes = build_manifest(transfer_id, file_meta, sha256s,
                                   comp_methods, encrypted, salt, parity_count,
                                   chunk_size_global, "AirQR Sender")

    print(f"Transfer ID: {transfer_id.hex()}")
    print(f"Files: {len(files)}, Encrypted: {encrypted}")
    print("Position receiver camera, then press ENTER to start.")
    print("  (Normal ACK mode needs this PC's webcam. For phone web receive use")
    print("   --web --broadcast with Receive (QR), or --optical with Optical.)")
    input()

    display = None
    try:
        from qr_utils import DisplayClosed, QRDisplay, QRScanner
        # Pre-check per-mode deps so error names the real package:
        # ascii needs only qrcode; image needs qrcode+cv2+numpy+PIL.
        __import__("qrcode")
        if display_mode == "image":
            __import__("cv2")
            __import__("numpy")
    except ModuleNotFoundError as e:
        print(f"Missing dependency for display/camera: {e.name}.")
        if display_mode == "image":
            print("Install with: py -m pip install opencv-python \"qrcode[pil]\" Pillow numpy")
            print("Or test without camera window: add --display ascii (needs only qrcode).")
        else:
            print("Install with: py -m pip install \"qrcode[pil]\" Pillow")
        return
    display = QRDisplay(display_mode, qr_scale=qr_scale)
    if encrypted:
        from core.crypto import encrypt, make_nonce
    if broadcast:
        try:
            mchunks = chunk_bytes(manifest_bytes, manifest_chunk)
            bpkts = []
            for i, mc in enumerate(mchunks):
                bpkts.append(Packet(transfer_id, 0xFFFFFFFF, len(mchunks), i, mc, FLAG_MANIFEST))
            # prepare file packets (reuse logic)
            file_packets_local = {}
            for fi, f in enumerate(files):
                fid = fi
                plain_chunks = file_plain_chunks[fi]
                dc = len(plain_chunks)
                parity_plain = rs_encode_chunks(plain_chunks, parity_count) if parity_count > 0 else []
                total = dc + len(parity_plain)
                pkts = {}
                for ci, chunk in enumerate(plain_chunks):
                    p = chunk
                    flags = FLAG_COMPRESSED if file_compressed[fi] else 0
                    if encrypted:
                        nonce = make_nonce(transfer_id, fid, ci)
                        p = encrypt(p, key, nonce)
                        flags |= FLAG_ENCRYPTED
                    if ci == dc - 1:
                        flags |= FLAG_FINAL
                    pkt = Packet(transfer_id, fid, total, ci, p, flags)
                    pkts[ci] = pkt
                for pj, par in enumerate(parity_plain):
                    p = par
                    flags = FLAG_PARITY
                    if file_compressed[fi]:
                        flags |= FLAG_COMPRESSED
                    if encrypted:
                        nonce = make_nonce(transfer_id, fid, dc + pj)
                        p = encrypt(p, key, nonce)
                        flags |= FLAG_ENCRYPTED
                    pkt = Packet(transfer_id, fid, total, dc + pj, p, flags)
                    pkts[dc + pj] = pkt
                file_packets_local[fid] = pkts
            for fid in sorted(file_packets_local):
                for ci in sorted(file_packets_local[fid]):
                    bpkts.append(file_packets_local[fid][ci])
            bpkts.append(Packet(transfer_id, 0, 0, 0, b"", FLAG_DONE))
            print("Broadcast mode: streaming packets. Press Ctrl+C to stop.")
            print(f"Params: chunk_size={chunk_size_global} parity={parity_count} "
                  f"frame_interval={frame_interval}s manifest_chunk={manifest_chunk} qr_scale={qr_scale}")
            while True:
                for pkt in bpkts:
                    display.show(pkt.to_qr())
                    time.sleep(frame_interval)
        except (KeyboardInterrupt, DisplayClosed):
            print("\nStopped.")
        finally:
            display.close()
        return

    try:
        scanner = QRScanner(camera_id)
        scanner.__enter__()
    except RuntimeError as exc:
        print(f"\nCamera error: {exc}")
        print("Normal ACK mode requires this PC/laptop webcam to scan the")
        print("receiver's ACK QR code. For a phone receiving in the web UI:")
        print(f"  QR receiver tab:  airqr send \"{source}\" --web --broadcast")
        print(f"  Optical tab:      airqr send \"{source}\" --optical")
        display.close()
        return

    try:
        # Send manifest
        mchunks = chunk_bytes(manifest_bytes, manifest_chunk)
        mtotal = len(mchunks)
        print(f"Sending manifest ({mtotal} chunks)...")
        print(f"Params: chunk_size={chunk_size_global} parity={parity_count} "
              f"manifest_chunk={manifest_chunk}")
        for i, mc in enumerate(mchunks):
            pkt = Packet(transfer_id, 0xFFFFFFFF, mtotal, i, mc, FLAG_MANIFEST)
            ok = _send_with_ack(pkt, display, scanner, transfer_id)
            if not ok:
                print(f"Manifest chunk {i} failed")

        # Prepare file packets
        file_packets = {}  # fid -> {chunk_index: Packet}
        for fi, f in enumerate(files):
            fid = fi
            plain_chunks = file_plain_chunks[fi]
            dc = len(plain_chunks)
            # parity over plain chunks
            parity_plain = rs_encode_chunks(plain_chunks, parity_count) if parity_count > 0 else []
            total = dc + len(parity_plain)
            pkts = {}
            # data chunks
            for ci, chunk in enumerate(plain_chunks):
                p = chunk
                flags = FLAG_COMPRESSED if file_compressed[fi] else 0
                if encrypted:
                    nonce = make_nonce(transfer_id, fid, ci)
                    p = encrypt(p, key, nonce)
                    flags |= FLAG_ENCRYPTED
                if ci == dc - 1:
                    flags |= FLAG_FINAL
                pkt = Packet(transfer_id, fid, total, ci, p, flags)
                pkts[ci] = pkt
            # parity
            for pj, par in enumerate(parity_plain):
                p = par
                flags = FLAG_PARITY
                if file_compressed[fi]:
                    flags |= FLAG_COMPRESSED
                if encrypted:
                    nonce = make_nonce(transfer_id, fid, dc + pj)
                    p = encrypt(p, key, nonce)
                    flags |= FLAG_ENCRYPTED
                pkt = Packet(transfer_id, fid, total, dc + pj, p, flags)
                pkts[dc + pj] = pkt
            file_packets[fid] = (pkts, dc, len(parity_plain))
            print(f"Sending file {fi + 1}/{len(files)}: {f['rel']} ({dc} chunks)")
            for ci in range(total):
                pkt = pkts[ci]
                ok = _send_with_ack(pkt, display, scanner, transfer_id)
                if not ok:
                    print(f"  chunk {ci} failed (FEC may recover)")

        # Done
        done_pkt = Packet(transfer_id, 0, 0, 0, b"", FLAG_DONE)
        for _ in range(3):
            display.show(done_pkt.to_qr())
            time.sleep(0.5)

        # Recovery rounds
        for rnd in range(RETRY_ROUNDS):
            raw = scanner.scan(timeout=3.0, filter_fn=lambda s: is_ack_transfer(s, transfer_id))
            if not raw:
                break
            try:
                ap = Packet.from_qr(raw)
            except Exception:
                break
            parsed = parse_ack(ap)
            if parsed is None:
                continue
            _chunk_index, ok, missing = parsed
            if ok or not missing:
                print("Receiver reports complete.")
                break
            fid = ap.file_id
            if fid not in file_packets:
                continue
            pkts, dc, pc = file_packets[fid]
            print(f"Retransmitting {len(missing)} chunks for file {fid}")
            for mi in missing:
                if mi in pkts:
                    _send_with_ack(pkts[mi], display, scanner, transfer_id)

        print("Transfer finished.")
    except DisplayClosed:
        print("\nDisplay window closed; stopping transfer.")
    finally:
        scanner.release()
        display.close()


def send_optical(source, display_mode="image", frame_interval=1.2, qr_scale=0.90):
    """Send one file with the OptiTransfer optical-grid protocol (screen -> camera)."""
    from core import optical

    if os.path.isdir(source):
        print("Optical mode supports a single file, please pass a file path.")
        return
    if not os.path.isfile(source):
        print(f"File not found: {source}")
        return
    try:
        info = optical.prepare_optical_source(source)
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"Cannot prepare optical transfer: {exc}")
        return

    transfer_id = os.urandom(8)
    print(f"Optical transfer ID: {transfer_id.hex()}")
    print(f"File: {info['filename']} ({info['size']} bytes, {info['total_chunks']} chunks)")
    print(f"SHA-256: {info['sha256']}")
    print("Position receiver camera on the grid window, then press ENTER to start.")
    try:
        input()
    except EOFError:
        pass

    if display_mode == "image":
        try:
            for mod in ("qrcode", "cv2", "numpy", "PIL"):
                __import__(mod)
        except ModuleNotFoundError as exc:
            print(f"Missing dependency for optical display: {exc.name}. Install with: pip install .")
            return
    from qr_utils import OpticalDisplay

    display = OpticalDisplay(display_mode, qr_scale=qr_scale)
    round_id = 1
    sequences = range(1, info["total_chunks"] + 1)
    try:
        while True:
            try:
                frames = optical.build_round_frames(info, transfer_id, round_id, sequences)
            except (OSError, ValueError, RuntimeError) as exc:
                print(f"Optical transfer aborted: {exc}")
                break
            for index, frame in enumerate(frames):
                if index == 0:
                    caption = f"round {round_id} META"
                elif index == len(frames) - 1:
                    caption = f"round {round_id} END"
                else:
                    caption = f"round {round_id} DATA {index}/{len(frames) - 2}"
                display.show(frame, caption=caption)
                time.sleep(max(0.05, float(frame_interval)))
            print(f"Round {round_id} shown: META, {len(frames) - 2} DATA, END.")
            if info["total_chunks"] == 0:
                break
            try:
                answer = input(
                    "Resend missing chunks (e.g. 4,6,9-12 or all; 'check' for META+END; Enter to finish): "
                )
            except EOFError:
                answer = ""
            if not answer.strip():
                break
            try:
                sequences = optical.parse_sequence_input(answer, info["total_chunks"])
            except ValueError as exc:
                print(f"Invalid selection: {exc}")
                continue
            if round_id >= optical.MAX_ROUND_ID:
                print("Maximum resend rounds reached.")
                break
            round_id += 1
        display.show(optical.finish_frame(info, transfer_id, max(1, round_id)),
                     caption="FINISH")
        time.sleep(min(1.0, max(0.2, float(frame_interval))))
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        display.close()


def _send_with_ack(pkt, display, scanner, transfer_id):
    def filt(s):
        try:
            ap = Packet.from_qr(s)
            return (ap.flags & FLAG_ACK and ap.transfer_id == transfer_id
                    and ap.file_id == pkt.file_id and ap.chunk_index == pkt.chunk_index)
        except Exception:
            return False
    data_str = pkt.to_qr()
    for attempt in range(MAX_RETRIES):
        display.show(data_str)
        ack_str = scanner.scan(timeout=ACK_TIMEOUT, filter_fn=filt)
        if ack_str:
            try:
                ap = Packet.from_qr(ack_str)
                pl = ap.payload
                if pl and pl[0] == 0:
                    return True
                if pl and pl[0] == 1:
                    # nak -> retry
                    pass
                else:
                    return True
            except Exception:
                pass
        time.sleep(0.1)
    return False


def main():
    parser = argparse.ArgumentParser(prog="airqr")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_send = sub.add_parser("send")
    p_send.add_argument("source")
    p_send.add_argument("--encrypt", action="store_true")
    p_send.add_argument("--passphrase", default=None)
    p_send.add_argument("--display", default="image", choices=["image", "ascii"])
    p_send.add_argument("--camera", type=int, default=0)
    p_send.add_argument("--web", action="store_true", help="Web-compatible: no compression/encryption/FEC")
    p_send.add_argument("--broadcast", action="store_true", help="Broadcast/loop packets without ACK (for mobile/web receivers)")
    p_send.add_argument("--chunk-size", type=int, default=0, help="Override chunk size in bytes (0=auto, 200-2000)")
    p_send.add_argument("--parity", type=int, default=None, help="Override parity/FEC count (0-4, default 2, 0 in --web)")
    p_send.add_argument("--frame-interval", type=float, default=1.2, help="Broadcast frame interval in seconds (0.5-3.0)")
    p_send.add_argument("--manifest-chunk", type=int, default=800, help="Manifest chunk size in bytes")
    p_send.add_argument("--qr-scale", type=float, default=0.90, help="PC QR window size as fraction of screen width (0.3-1.0, default 0.90). Larger = easier for phone to scan from distance.")
    p_send.add_argument("--optical", action="store_true", help="Send one file using the 96x64 optical-grid protocol (OptiTransfer v1); receive in web Optical tab")
    args = parser.parse_args()
    if args.cmd == "send" and args.optical:
        send_optical(args.source, args.display, args.frame_interval, args.qr_scale)
        return
    passphrase = args.passphrase
    if args.encrypt and not passphrase:
        passphrase = getpass.getpass("Passphrase: ")
    if args.cmd == "send":
        send_transfer(args.source, passphrase, args.display, args.camera, args.web, args.broadcast,
                      args.chunk_size, args.parity, args.frame_interval, args.manifest_chunk,
                      args.qr_scale)


if __name__ == "__main__":
    main()
