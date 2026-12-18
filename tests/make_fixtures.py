"""Generate deterministic E2E image fixtures (requires Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from PIL.PngImagePlugin import PngInfo
import os
import random

OUT = Path(__file__).resolve().parent.parent / ".cache" / "e2e" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)


def font(size, bold=False):
    names = ["arialbd.ttf", "segoeuib.ttf"] if bold else ["arial.ttf", "segoeui.ttf"]
    candidates = []
    font_dir = os.environ.get("DECOUPLE_FONT_DIR")
    if font_dir:
        candidates.extend(os.path.join(font_dir, name) for name in names)
    candidates.extend("C:/Windows/Fonts/" + name for name in names)
    candidates.append(
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold
        else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    )
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            pass
    return ImageFont.load_default()


def make_doc():
    rng = random.Random(7)
    w, h = 720, 440
    img = Image.new("RGB", (w, h), (246, 240, 224))
    d = ImageDraw.Draw(img)
    # paper texture
    for _ in range(5000):
        x, y = rng.randrange(w), rng.randrange(h)
        c = rng.choice([(238, 231, 214), (250, 246, 234), (230, 222, 202)])
        d.point((x, y), fill=c)
    # header band
    d.rectangle([0, 0, w, 86], fill=(26, 26, 58))
    d.text((40, 24), "CITY ARCHIVE / RECORD 0417", fill=(244, 234, 211), font=font(30, True))
    # body text
    body = font(22)
    d.text((48, 126), "Full name:  LIN WEI", fill=(26, 26, 58), font=body)
    d.text((48, 170), "ID NUMBER:  204817", fill=(26, 26, 58), font=font(30, True))
    d.text((48, 226), "Address: 17 Harbour Road, Unit 3", fill=(26, 26, 58), font=body)
    d.text((48, 268), "Phone: 555-0142", fill=(26, 26, 58), font=body)
    # signature scribble
    pts = [(430, 330), (460, 300), (478, 340), (505, 286), (530, 346), (560, 300), (596, 332)]
    d.line(pts, fill=(26, 26, 58), width=4)
    # red stamp
    d.ellipse([540, 120, 660, 240], outline=(210, 50, 48), width=5)
    d.text((572, 166), "SEAL", fill=(210, 50, 48), font=font(26, True))
    # footer rule
    d.line([(40, 388), (w - 40, 388)], fill=(26, 26, 58), width=2)
    d.text((40, 398), "decode test document", fill=(120, 110, 96), font=font(15))
    meta = PngInfo()
    meta.add_text("Author", "DECOUPLE-selftest")
    meta.add_text("Comment", "synthetic fixture with text metadata")
    img.save(OUT / "doc.png", pnginfo=meta)
    clean = img.copy()
    clean.save(OUT / "doc-clean.png")


def make_photo():
    w, h = 640, 420
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = (int(40 + 120 * x / w), int(70 + 90 * y / h), int(120 + 80 * (1 - x / w)))
    d = ImageDraw.Draw(img)
    d.rectangle([60, 70, 260, 250], fill=(240, 196, 64), outline=(26, 26, 58), width=4)
    d.ellipse([360, 120, 560, 320], fill=(255, 58, 56), outline=(244, 234, 211), width=5)
    d.polygon([(210, 330), (300, 210), (390, 330)], fill=(26, 26, 58))
    d.text((64, 282), "MEMBER 204817", fill=(250, 246, 234), font=font(26, True))
    d.text((64, 320), "photo fixture / scan line", fill=(230, 230, 240), font=font(16))
    # subtle texture
    for i in range(0, w, 24):
        d.line([(i, 0), (i, h)], fill=None, width=0)
    exif = Image.Exif()
    exif[0x010F] = "DecoyCam"
    exif[0x0110] = "DC-2048"
    exif[0x0132] = "2026:01:01 10:00:00"
    exif[0x0131] = "DECOUPLE fixture builder"
    img.save(OUT / "photo.jpg", quality=95, exif=exif.tobytes())


def make_large():
    """Large fixture for Worker/responsiveness/cancellation tests (2400x1600)."""
    w, h = 2400, 1600
    sw, sh = 600, 400
    small = Image.new("RGB", (sw, sh))
    spx = small.load()
    for y in range(sh):
        for x in range(sw):
            spx[x, y] = (int(30 + 150 * x / sw), int(60 + 120 * y / sh), int(170 - 90 * x / sw + 40 * (y % 32) / 32))
    img = small.resize((w, h), Image.NEAREST)
    d = ImageDraw.Draw(img)
    d.rectangle([200, 220, 1100, 660], fill=(240, 196, 64), outline=(26, 26, 58), width=10)
    d.text((260, 300), "LARGE 2400x1600 / 204817", fill=(26, 26, 58), font=font(72, True))
    d.ellipse([1500, 800, 2200, 1400], fill=(200, 60, 56), outline=(244, 234, 211), width=12)
    d.text((1600, 1040), "CONFIDENTIAL", fill=(250, 246, 234), font=font(48, True))
    img.save(OUT / "large.png", compress_level=1)


def make_huge():
    """Oversized 42 MP fixture to test the import pixel guard (tiny on disk)."""
    img = Image.new("RGB", (7000, 6000), (200, 120, 60))
    img.save(OUT / "huge.png", compress_level=1)


if __name__ == "__main__":
    make_doc()
    make_photo()
    make_large()
    make_huge()
    print("fixtures written to", OUT)
