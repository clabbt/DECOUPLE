#!/usr/bin/env python3
"""Generate DECOUPLE app icons: a blocky pixel-mosaic "D" in the Duotone Poster palette."""
import pathlib
from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
ASSETS = ROOT / "assets"
BUILD.mkdir(exist_ok=True)
ASSETS.mkdir(exist_ok=True)

PAPER = (244, 234, 211, 255)
INK = (26, 26, 58, 255)
RED = (255, 58, 56, 255)

S = 1024
img = Image.new("RGBA", (S, S), PAPER)
d = ImageDraw.Draw(img)

# Deep-blue poster frame.
FRAME = 48
d.rectangle([0, 0, S - 1, S - 1], outline=INK, width=FRAME)

# Pixel grid: 5 columns x 7 rows, blocky "D".
COLS, ROWS = 5, 7
BLOCK, GAP = 112, 14
gw = COLS * BLOCK + (COLS - 1) * GAP
gh = ROWS * BLOCK + (ROWS - 1) * GAP
x0 = (S - gw) // 2
y0 = (S - gh) // 2

def cell(col, row, color, inset=0, size=None):
    x = x0 + col * (BLOCK + GAP) + inset
    y = y0 + row * (BLOCK + GAP) + inset
    sz = size if size is not None else BLOCK
    d.rectangle([x, y, x + sz - 1, y + sz - 1], fill=color)

# Top and bottom strokes.
for c in range(4):
    cell(c, 0, INK)
    cell(c, ROWS - 1, INK)
# Left stem.
for r in range(1, ROWS - 1):
    cell(0, r, INK)
# Right side in signal red (the redacted edge).
for r in range(1, ROWS - 1):
    cell(COLS - 1, r, RED)
# One redacted block dissolves into smaller mosaic tiles.
mr, mc = 3, COLS - 1
x = x0 + mc * (BLOCK + GAP)
y = y0 + mr * (BLOCK + GAP)
half = (BLOCK - 10) // 2
cell(mc, mr, PAPER)
for dx, dy, color in [(0, 0, RED), (1, 0, INK), (0, 1, INK), (1, 1, RED)]:
    d.rectangle([x + dx * (half + 10), y + dy * (half + 10),
                 x + dx * (half + 10) + half - 1, y + dy * (half + 10) + half - 1], fill=color)

img.save(BUILD / "icon.png")
resample = Image.Resampling.LANCZOS
sizes = [256, 128, 64, 48, 32, 24, 16]
frames = [img.resize((s, s), resample) for s in sizes]
frames[0].save(BUILD / "icon.ico", format="ICO", sizes=[(s, s) for s in sizes], append_images=frames[1:])

# UI/favicon rendition (2x for 34px brand mark).
ui = img.resize((256, 256), resample)
ui.save(ASSETS / "icon.png")
print("icons written:", BUILD / "icon.png", BUILD / "icon.ico", ASSETS / "icon.png")
