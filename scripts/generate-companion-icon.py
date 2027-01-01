"""Render the original CLT // ORBITAL companion icon (no third-party assets).

Run from the repository root with Python 3 and Pillow installed:

    python scripts/generate-companion-icon.py

The script writes rust/clt-backend/assets/clt-orbital.png (1024 px source) and
clt-orbital.ico (16-256 px frames). It is a development aid only and is not
part of the normal npm/cargo build. The icon is drawn entirely from geometric
primitives in the SHIPBOARD palette; no external image, font, or logo is used.
"""
from pathlib import Path
from math import cos, sin, radians
from PIL import Image, ImageDraw, ImageFilter

out_dir = Path("rust/clt-backend/assets")
out_dir.mkdir(parents=True, exist_ok=True)

S = 1024          # final size
K = 3             # supersample factor
W = S * K
img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
d = ImageDraw.Draw(img)


def sc(v):
    return int(round(v * K))


def rgba(hexcolor, a=255):
    h = hexcolor.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


# Rounded-square hull, dark shipboard plate.
d.rounded_rectangle([sc(44), sc(44), sc(980), sc(980)], radius=sc(218), fill=rgba("#05090f"), outline=rgba("#1c3943"), width=sc(14))
d.rounded_rectangle([sc(77), sc(77), sc(947), sc(947)], radius=sc(190), outline=rgba("#77d3e1", 44), width=sc(5))

cx = cy = 512.0

# Subtle inner glow disc.
glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([sc(cx - 345), sc(cy - 345), sc(cx + 345), sc(cy + 345)], fill=rgba("#0b2230", 190))
glow = glow.filter(ImageFilter.GaussianBlur(sc(34)))
img.alpha_composite(glow)


def ring(radius, width, color, start=None, end=None):
    r = sc(radius)
    w = sc(width)
    box = [sc(cx) - r, sc(cy) - r, sc(cx) + r, sc(cy) + r]
    if start is None:
        d.ellipse(box, outline=color, width=w)
    else:
        d.arc(box, start=start, end=end, fill=color, width=w)
        for ang in (start, end):
            x = sc(cx) + radius * K * cos(radians(ang))
            y = sc(cy) + radius * K * sin(radians(ang))
            rad = w / 2
            d.ellipse([x - rad, y - rad, x + rad, y + rad], fill=color)


# Outer dial ring + two brighter operational arcs.
ring(326, 22, rgba("#38525d", 230))
ring(326, 48, rgba("#e8eff4", 245), 270, 332)
ring(326, 48, rgba("#77d3e1", 245), 90, 152)
# Inner instrument arcs.
ring(204, 20, rgba("#77d3e1", 230), 274, 328)
ring(204, 20, rgba("#9caeb9", 210), 92, 148)
# Cardinal index marks.
for ang in (0, 90, 180, 270):
    x0 = cx + 364 * cos(radians(ang)); y0 = cy + 364 * sin(radians(ang))
    x1 = cx + 414 * cos(radians(ang)); y1 = cy + 414 * sin(radians(ang))
    d.line([sc(x0), sc(y0), sc(x1), sc(y1)], fill=rgba("#e8eff4", 180), width=sc(18))
# Diagonal index marks (short, cyan).
for ang in (45, 135, 225, 315):
    x0 = cx + 250 * cos(radians(ang)); y0 = cy + 250 * sin(radians(ang))
    x1 = cx + 280 * cos(radians(ang)); y1 = cy + 280 * sin(radians(ang))
    d.line([sc(x0), sc(y0), sc(x1), sc(y1)], fill=rgba("#77d3e1", 170), width=sc(12))

# Oxide-red diamond core, with a silver dot.
half = 128
d.polygon([(sc(cx), sc(cy - half)), (sc(cx + half), sc(cy)), (sc(cx), sc(cy + half)), (sc(cx - half), sc(cy))],
          fill=rgba("#7a2832"), outline=rgba("#d65a63", 255), width=sc(18))
half2 = 86
d.polygon([(sc(cx), sc(cy - half2 - 8)), (sc(cx + half2 + 8), sc(cy)), (sc(cx), sc(cy + half2 + 8)), (sc(cx - half2 - 8), sc(cy))],
          outline=rgba("#e8eff4", 225), width=sc(10))
r = 30
d.ellipse([sc(cx - r), sc(cy - r), sc(cx + r), sc(cy + r)], fill=rgba("#e8eff4"))

# Downsample and save.
final = img.resize((S, S), Image.LANCZOS)
final.save(out_dir / "clt-orbital.png", optimize=True)
final.save(out_dir / "clt-orbital.ico", format="ICO", sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)])
print("wrote", out_dir / "clt-orbital.ico", "and", out_dir / "clt-orbital.png")
