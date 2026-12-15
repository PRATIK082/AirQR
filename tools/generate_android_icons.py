#!/usr/bin/env python3
"""Generate AirQR Android launcher icons (legacy PNGs), Play Store 512 icon,
feature graphic, and adaptive-icon vector drawables.

Run from the repository root:
    python tools/generate_android_icons.py
Requires Pillow (already a desktop dependency).
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "mobile" / "android" / "app" / "src" / "main" / "res"
STORE = ROOT / "mobile" / "android" / "store-assets"

BG_TOP = (9, 16, 30)
BG_BOTTOM = (15, 45, 62)
WHITE = (245, 250, 255, 255)
CYAN = (103, 232, 249, 255)
BLUE = (79, 140, 255, 255)


def gradient(size):
    img = Image.new("RGBA", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(int(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3)) + (255,)
    return img


def draw_motif(draw, x, y, s, mono=False):
    """Draw QR-style motif in a box of side s at (x, y)."""
    def rrect(box, r, fill=None, outline=None, width=1):
        draw.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)

    u = s / 100.0
    white = WHITE if not mono else WHITE
    cyan = CYAN if not mono else WHITE
    blue = BLUE if not mono else WHITE
    # three QR finder frames
    for fx, fy in ((0, 0), (62, 0), (0, 62)):
        rrect((x + fx * u, y + fy * u, x + (fx + 28) * u, y + (fy + 28) * u),
              max(2, int(5 * u)), outline=white, width=max(2, int(7 * u)))
        rrect((x + (fx + 9) * u, y + (fy + 9) * u, x + (fx + 19) * u, y + (fy + 19) * u),
              max(1, int(2.5 * u)), fill=white)
    # data blocks
    blocks = [
        (64, 64, 14, cyan), (80, 80, 14, cyan), (64, 82, 10, white),
        (84, 64, 10, white), (78, 46, 9, blue), (46, 78, 9, blue),
    ]
    for bx, by, bs, col in blocks:
        rrect((x + bx * u, y + by * u, x + (bx + bs) * u, y + (by + bs) * u),
              max(1, int(2.5 * u)), fill=col)


def icon_image(size, shape="rounded", full_bleed=False):
    base = gradient(size)
    if not full_bleed:
        mask = Image.new("L", (size, size), 0)
        md = ImageDraw.Draw(mask)
        if shape == "circle":
            md.ellipse((0, 0, size - 1, size - 1), fill=255)
        else:
            md.rounded_rectangle((0, 0, size - 1, size - 1), radius=int(size * 0.22), fill=255)
        base.putalpha(mask)
    draw = ImageDraw.Draw(base)
    s = int(size * 0.60)
    off = (size - s) // 2
    draw_motif(draw, off, off, s)
    return base


def save_png(img, path, size=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    out = img.resize((size, size), Image.LANCZOS) if size else img
    out.save(path, "PNG", optimize=True)


def write_xml(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


ADAPTIVE_FOREGROUND = """<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- Three QR finder frames -->
    <path android:strokeColor="#FFFFFF" android:strokeWidth="4"
        android:fillColor="#00000000"
        android:pathData="M24,24 h20 v20 h-20 z M64,24 h20 v20 h-20 z M24,64 h20 v20 h-20 z" />
    <path android:fillColor="#FFFFFF"
        android:pathData="M31,31 h6 v6 h-6 z M71,31 h6 v6 h-6 z M31,71 h6 v6 h-6 z" />
    <!-- Data blocks -->
    <path android:fillColor="#67E8F9"
        android:pathData="M64,64 h9 v9 h-9 z M78,78 h6 v6 h-6 z" />
    <path android:fillColor="#4F8CFF"
        android:pathData="M78,64 h6 v6 h-6 z M64,78 h6 v6 h-6 z" />
    <path android:fillColor="#FFFFFF"
        android:pathData="M82,49 h5 v5 h-5 z M49,82 h5 v5 h-5 z" />
</vector>
"""

ADAPTIVE_MONOCHROME = """<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path android:strokeColor="#FFFFFF" android:strokeWidth="4"
        android:fillColor="#00000000"
        android:pathData="M24,24 h20 v20 h-20 z M64,24 h20 v20 h-20 z M24,64 h20 v20 h-20 z" />
    <path android:fillColor="#FFFFFF"
        android:pathData="M31,31 h6 v6 h-6 z M71,31 h6 v6 h-6 z M31,71 h6 v6 h-6 z M64,64 h9 v9 h-9 z M78,78 h6 v6 h-6 z M78,64 h6 v6 h-6 z M64,78 h6 v6 h-6 z M82,49 h5 v5 h-5 z M49,82 h5 v5 h-5 z" />
</vector>
"""


def main():
    sizes = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for density, px in sizes.items():
        save_png(icon_image(1024, "rounded"), RES / f"mipmap-{density}" / "ic_launcher.png", px)
        save_png(icon_image(1024, "circle"), RES / f"mipmap-{density}" / "ic_launcher_round.png", px)

    write_xml(RES / "drawable" / "ic_launcher_foreground.xml", ADAPTIVE_FOREGROUND)
    write_xml(RES / "drawable" / "ic_launcher_monochrome.xml", ADAPTIVE_MONOCHROME)
    adaptive_v26 = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
"""
    adaptive_v33 = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
"""
    for name in ("ic_launcher", "ic_launcher_round"):
        write_xml(RES / "mipmap-anydpi-v26" / f"{name}.xml", adaptive_v26)
        write_xml(RES / "mipmap-anydpi-v33" / f"{name}.xml", adaptive_v33)

    write_xml(RES / "values" / "colors.xml", """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0B1220</color>
</resources>
""")

    STORE.mkdir(parents=True, exist_ok=True)
    play_icon = icon_image(512, full_bleed=True)
    play_icon.save(STORE / "play-icon-512.png", "PNG", optimize=True)

    # Feature graphic 1024x500
    fg = Image.new("RGBA", (1024, 500))
    gp = fg.load()
    for y in range(500):
        for x in range(1024):
            t = (x / 1024.0 + y / 500.0) / 2.0
            gp[x, y] = tuple(int(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3)) + (255,)
    fd = ImageDraw.Draw(fg)
    icon = icon_image(512, full_bleed=False).resize((300, 300), Image.LANCZOS)
    fg.alpha_composite(icon, (70, 100))
    font_paths = [r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\arialbd.ttf"]
    reg_paths = [r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arial.ttf"]
    def load_font(paths, sz):
        for p in paths:
            try:
                return ImageFont.truetype(p, sz)
            except OSError:
                pass
        return ImageFont.load_default()
    f_big = load_font(font_paths, 92)
    f_mid = load_font(reg_paths, 30)
    f_small = load_font(reg_paths, 24)
    fd.text((420, 120), "AirQR", font=f_big, fill=WHITE)
    fd.text((424, 238), "Offline screen-to-camera file transfer", font=f_mid, fill=CYAN)
    fd.text((424, 288), "QR codes + optical grid  ·  Android & web receiver", font=f_small, fill=WHITE)
    fd.text((424, 330), "No Wi-Fi  ·  No Bluetooth  ·  No cloud  ·  Open source", font=f_small, fill=(170, 195, 210, 255))
    fg.convert("RGB").save(STORE / "feature-graphic-1024x500.png", "PNG", optimize=True)

    print("Generated adaptive icons, legacy mipmaps, 512 Play icon, and feature graphic.")


if __name__ == "__main__":
    main()
