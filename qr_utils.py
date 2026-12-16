import os
import sys
import time


def _need(mod: str):
    try:
        return __import__(mod)
    except ImportError:
        raise ModuleNotFoundError(mod)


def _get_screen_size():
    try:
        import ctypes
        user32 = ctypes.windll.user32
        return user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
    except Exception:
        try:
            import tkinter as tk
            root = tk.Tk()
            w = root.winfo_screenwidth()
            h = root.winfo_screenheight()
            root.destroy()
            return w, h
        except Exception:
            return 1920, 1080

def _get_work_area():
    """Return the usable desktop rectangle (excludes the Windows taskbar)."""
    try:
        import ctypes
        from ctypes import wintypes
        rect = wintypes.RECT()
        # SPI_GETWORKAREA = 0x0030
        if ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0):
            width = max(0, rect.right - rect.left)
            height = max(0, rect.bottom - rect.top)
            if width and height:
                return rect.left, rect.top, width, height
    except Exception:
        pass
    width, height = _get_screen_size()
    return 0, 0, width, height


class DisplayClosed(Exception):
    """Raised when the user closes a display window."""


class QRDisplay:
    def __init__(self, mode: str = "image", qr_scale: float = 0.90, qr_height_scale: float = 0.85):
        self.mode = mode
        self.qr_scale = min(1.0, max(0.3, float(qr_scale)))
        self.qr_height_scale = min(1.0, max(0.3, float(qr_height_scale)))
        self.window_name = "QR Transfer - Display"
        self.screen_width, self.screen_height = _get_screen_size()
        self.work_left, self.work_top, self.work_width, self.work_height = _get_work_area()
        self._window_inited = False

    def _init_window(self, width: int | None = None, height: int | None = None):
        if self.mode != "image":
            return
        cv2 = _need("cv2")
        if not self._window_inited:
            cv2.namedWindow(self.window_name, cv2.WINDOW_NORMAL)
            try:
                cv2.setWindowProperty(self.window_name, cv2.WND_PROP_TOPMOST, 1)
            except Exception:
                pass
            self._window_inited = True
        if width and height:
            try:
                cv2.resizeWindow(self.window_name, int(width), int(height))
            except Exception:
                pass
            # Center inside the usable desktop, reserving room for the title bar
            # and a small margin so the bottom of the QR is never behind the taskbar.
            margin = 8
            decor_h = 48
            outer_h = int(height) + decor_h
            x = self.work_left + max(margin, (self.work_width - int(width)) // 2)
            y = self.work_top + max(margin, (self.work_height - outer_h) // 2)
            x = min(x, self.work_left + max(margin, self.work_width - int(width) - margin))
            y = min(y, self.work_top + max(margin, self.work_height - outer_h - margin))
            try:
                cv2.moveWindow(self.window_name, int(x), int(y))
            except Exception:
                pass

    def is_open(self) -> bool:
        if self.mode != "image" or not self._window_inited:
            return True
        try:
            cv2 = _need("cv2")
            return cv2.getWindowProperty(self.window_name, cv2.WND_PROP_VISIBLE) >= 1
        except Exception:
            return False

    def _check_open(self):
        if self.mode == "image" and self._window_inited and not self.is_open():
            raise DisplayClosed("Display window was closed")

    def show(self, data: str):
        self._check_open()
        qrcode = _need("qrcode")
        qr = qrcode.QRCode(
            version=None,
            error_correction=qrcode.constants.ERROR_CORRECT_L,
            box_size=1,
            border=2,
        )
        qr.add_data(data)
        qr.make(fit=True)

        if self.mode == "image":
            np = _need("numpy")
            cv2 = _need("cv2")
            img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
            arr = np.array(img)
            arr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
            h, w = arr.shape[:2]

            max_w = int(min(self.work_width * self.qr_scale, self.work_width - 32))
            max_h = int(min(self.work_height * self.qr_height_scale, self.work_height - 64))
            scale = min(max_w / w, max_h / h)
            scale = max(2, int(scale))

            if scale != 1:
                arr = cv2.resize(arr, (w * scale, h * scale), interpolation=cv2.INTER_NEAREST)

            self._init_window(arr.shape[1], arr.shape[0])
            cv2.imshow(self.window_name, arr)
            cv2.waitKey(1)
            if not self.is_open():
                raise DisplayClosed("Display window was closed")
        else:
            os.system("cls" if os.name == "nt" else "clear")
            mod = qr.modules
            size = len(mod)
            for r in range(size):
                line = ""
                for c in range(size):
                    line += "##" if mod[r][c] else "  "
                print(line)
            preview = data[:80].replace("\n", " ")
            print(f"\n{'-' * 60}")
            print(f"  {preview}{'...' if len(data) > 80 else ''}")
            print(f"{'-' * 60}")

    def show_text(self, text: str):
        if self.mode == "image":
            cv2 = _need("cv2")
            np = _need("numpy")
            self._check_open()
            cw = int(min(self.work_width * 0.80, self.work_width - 32))
            ch = int(min(self.work_height * 0.60, self.work_height - 64))
            self._init_window(cw, ch)
            canvas = np.ones((ch, cw, 3), dtype=np.uint8) * 255

            lines = text.split("\n")
            font_scale = max(0.6, min(1.8, cw / 700))
            font = cv2.FONT_HERSHEY_SIMPLEX
            thickness = 2
            line_heights = []
            total_h = 0
            for line in lines:
                (fw, fh), _ = cv2.getTextSize(line, font, font_scale, thickness)
                line_heights.append(fh)
                total_h += fh + 20
            total_h -= 20

            start_y = (ch - total_h) // 2 + line_heights[0]
            y = start_y
            for i, line in enumerate(lines):
                (fw, fh), _ = cv2.getTextSize(line, font, font_scale, thickness)
                x = (cw - fw) // 2
                cv2.putText(canvas, line, (x, y), font, font_scale, (0, 0, 0), thickness)
                if i + 1 < len(lines):
                    y += line_heights[i] + 20
                else:
                    y += line_heights[i]

            cv2.imshow(self.window_name, canvas)
            cv2.waitKey(1)
            if not self.is_open():
                raise DisplayClosed("Display window was closed")
        else:
            os.system("cls" if os.name == "nt" else "clear")
            print(text)

    def close(self):
        if self.mode == "image":
            try:
                cv2 = _need("cv2")
                cv2.destroyWindow(self.window_name)
            except Exception:
                pass
            try:
                cv2.waitKey(1)
            except Exception:
                pass
            self._window_inited = False


class OpticalDisplay:
    """Render 96x64 optical-grid frames (OptiTransfer protocol) on screen."""

    def __init__(self, mode: str = "image", qr_scale: float = 0.75):
        self.mode = mode
        self.scale = min(1.0, max(0.3, float(qr_scale)))
        self.window_name = "AirQR Optical Transfer"
        self.screen_width, self.screen_height = _get_screen_size()
        self._window_inited = False

    def _init_window(self, width: int, height: int):
        cv2 = _need("cv2")
        if not self._window_inited:
            cv2.namedWindow(self.window_name, cv2.WINDOW_NORMAL)
            try:
                cv2.setWindowProperty(self.window_name, cv2.WND_PROP_TOPMOST, 1)
            except Exception:
                pass
            self._window_inited = True
        x = max(0, (self.screen_width - width) // 2)
        y = max(0, (self.screen_height - height) // 2)
        try:
            cv2.moveWindow(self.window_name, x, y)
        except Exception:
            pass

    def show(self, frame_bytes: bytes, caption: str = ""):
        from core.optical import GRID_COLS, GRID_ROWS, bytes_to_grid

        grid = bytes_to_grid(frame_bytes)
        if self.mode != "image":
            os.system("cls" if os.name == "nt" else "clear")
            if caption:
                print(caption)
            for row in grid:
                print("".join("##" if bit else "  " for bit in row))
            return

        cv2 = _need("cv2")
        np = _need("numpy")
        arr = np.array(grid, dtype=np.uint8) * 255
        max_w = int(self.screen_width * self.scale)
        max_h = int(self.screen_height * self.scale)
        caption_h = 34 if caption else 0
        pad = 14
        scale = max(2, min((max_w - 2 * pad) // GRID_COLS,
                           (max_h - caption_h - 2 * pad) // GRID_ROWS))
        grid_w, grid_h = GRID_COLS * scale, GRID_ROWS * scale
        big = cv2.resize(arr, (grid_w, grid_h), interpolation=cv2.INTER_NEAREST)
        big = cv2.cvtColor(big, cv2.COLOR_GRAY2BGR)
        canvas = np.zeros((grid_h + caption_h + 2 * pad,
                           grid_w + 2 * pad, 3), dtype=np.uint8)
        canvas[:] = (16, 18, 24)  # dark slate background (BGR)
        top = caption_h + pad
        canvas[top:top + grid_h, pad:pad + grid_w] = big
        # Bright cyan frame around the grid for the receiver's 4-corner alignment.
        cv2.rectangle(canvas, (pad - 4, top - 4),
                      (pad + grid_w + 3, top + grid_h + 3),
                      (255, 255, 0), 4)
        if caption:
            cv2.putText(canvas, caption, (pad, 24),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.6,
                        (235, 245, 250), 1, cv2.LINE_AA)
        title = f"{self.window_name} - {caption}" if caption else self.window_name
        self._init_window(grid_w + 2 * pad, grid_h + caption_h + 2 * pad)
        try:
            cv2.setWindowTitle(self.window_name, title)
        except Exception:
            pass
        cv2.imshow(self.window_name, canvas)
        cv2.waitKey(1)

    def close(self):
        if self.mode != "image":
            return
        try:
            cv2 = _need("cv2")
            cv2.destroyWindow(self.window_name)
            cv2.waitKey(1)
        except Exception:
            pass


class QRScanner:
    def __init__(self, camera_id: int = 0):
        self.camera_id = camera_id
        self.cap = None
        self.window_name = "QR Transfer - Camera"
        self._window_inited = False

    def _init_window(self):
        if not self._window_inited:
            cv2 = _need("cv2")
            cv2.namedWindow(self.window_name, cv2.WINDOW_NORMAL)
            try:
                cv2.setWindowProperty(self.window_name, cv2.WND_PROP_TOPMOST, 1)
            except Exception:
                pass
            x = max(0, self.screen_width - 680) if hasattr(self, 'screen_width') else 0
            y = 0
            cv2.moveWindow(self.window_name, x, y)
            self._window_inited = True

    def __enter__(self):
        cv2 = _need("cv2")
        self.screen_width, self.screen_height = _get_screen_size()
        self.cap = cv2.VideoCapture(self.camera_id)
        if not self.cap.isOpened():
            raise RuntimeError(f"Cannot open camera #{self.camera_id}")
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        self._init_window()
        return self

    def __exit__(self, *args):
        self.release()

    def release(self):
        if self.cap:
            self.cap.release()
            self.cap = None
        try:
            cv2 = _need("cv2")
            cv2.destroyWindow(self.window_name)
        except Exception:
            pass
        cv2.waitKey(1)

    def scan(self, timeout: float = 2, filter_fn=None) -> str | None:
        """Scan for QR codes. Returns the first decoded string matching filter_fn,
        or any QR if filter_fn is None."""
        if not self.cap:
            raise RuntimeError("Scanner not opened. Use 'with' block.")
        cv2 = _need("cv2")
        detector = cv2.QRCodeDetector()
        start = time.time()
        while time.time() - start < timeout:
            ret, frame = self.cap.read()
            if not ret:
                time.sleep(0.05)
                continue
            data, points, _ = detector.detectAndDecode(frame)
            if data:
                if filter_fn is None or filter_fn(data):
                    return data
            cv2.imshow(self.window_name, frame)
            key = cv2.waitKey(50)
            if key & 0xFF == ord("q"):
                break
        return None
