#!/usr/bin/env python3
"""DECOUPLE export pixel verifier (Pillow).

Reads the real files downloaded by tests/e2e.cjs from .cache/e2e/artifacts and
checks them against the original fixtures and the recorded region rectangles:
  * hard PNG   : outside identical, inside exactly the fill color, no metadata
  * hard JPEG  : outside near-identical, inside replaced (low residual to fill)
  * hard WebP  : same as JPEG
  * interfere  : standalone interference (region scope): outside identical, inside replaced
  * interfere-full: standalone interference (full-frame scope, decoy base): whole-frame
                  pixels affected, inside replaced, EXIF stripped
  * interfere-standalone: interference alone with zero regions (full-frame): whole frame
                  lightly perturbed through the outside-only path, no region reads
  * decoy glyphs: outside near-identical (JPEG decode tolerance), inside heavily
                  different from the original, non-constant decoy, EXIF stripped

Run after tests/e2e.cjs:
  <bundled python> tests/verify_exports.py
"""
import json
import pathlib
import sys

import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "e2e"
ART = CACHE / "artifacts"
FIX = CACHE / "fixtures"
RESULT = json.loads((CACHE / "result.json").read_text(encoding="utf-8"))

FAILS = []
PASSES = []


def check(name, cond, detail):
    (PASSES if cond else FAILS).append(name)
    print(("PASS  " if cond else "FAIL  ") + name + " :: " + detail)


def rgb(path):
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.int16)


def mask_of(shape, regions):
    m = np.zeros(shape[:2], dtype=bool)
    for r in regions:
        m[r["y"]:r["y"] + r["h"], r["x"]:r["x"] + r["w"]] = True
    return m


def mae(a, b, m):
    return float(np.abs(a[m].astype(np.float64) - b[m].astype(np.float64)).mean())


def metadata_report(path):
    with Image.open(path) as im:
        exif = im.getexif()
        info_keys = sorted(k for k in im.info.keys())
        bad_keys = [k for k in info_keys if any(t in k.lower() for t in
                    ("exif", "xmp", "icc", "comment", "author", "software", "date", "thumb", "photoshop", "adobe"))]
        exif_tags = sorted(exif.keys())
    return exif_tags, bad_keys, info_keys


def expect_clean_metadata(label, path):
    exif_tags, bad_keys, info_keys = metadata_report(path)
    check(label + " metadata clean", len(exif_tags) == 0 and len(bad_keys) == 0,
          "exif_tags=" + str(exif_tags) + " bad_info=" + str(bad_keys) + " info_keys=" + str(info_keys))


def load_art(name):
    p = ART / name
    check("artifact present: " + name, p.exists(), str(p.relative_to(ROOT)) + " bytes=" + (str(p.stat().st_size) if p.exists() else "0"))
    return p


def main():
    hard_regions = RESULT["files"]["hardRegions"]
    decoy_regions = RESULT["files"]["decoyRegions"]
    inter_regions = RESULT["files"]["interfereRegions"]
    inter_full_regions = RESULT["files"]["interfereFullRegions"]

    # ---------- Case B: hard erase ----------
    doc = rgb(FIX / "doc.png")
    h, w = doc.shape[:2]
    hard_mask = mask_of(doc.shape, hard_regions)
    fill = np.array([26, 26, 58], dtype=np.int16)  # #1a1a3a default solid fill

    png = load_art("hard-doc-decoupled-png.png")
    out = rgb(png)
    check("hard PNG dimensions", out.shape == doc.shape, "out=%s orig=%s" % (out.shape, doc.shape))
    check("hard PNG outside untouched", int(np.abs(out[~hard_mask] - doc[~hard_mask]).max()) == 0,
          "outside pixels=%d max_abs_diff=%d" % (int((~hard_mask).sum()), int(np.abs(out[~hard_mask] - doc[~hard_mask]).max())))
    check("hard PNG outside count matches handoff audit",
          int((~hard_mask).sum()) == RESULT["cases"]["hard"]["audit"]["outsidePixelsCopied"],
          "outside=%d audit=%d" % (int((~hard_mask).sum()), RESULT["cases"]["hard"]["audit"]["outsidePixelsCopied"]))
    inside_png = out[hard_mask]
    check("hard PNG inside exactly fill color", bool(np.all(inside_png == fill)),
          "unique_rgb=%s inside_pixels=%d" % (np.unique(inside_png.reshape(-1, 3), axis=0).tolist()[:4], inside_png.shape[0]))
    check("hard PNG inside differs from original", mae(out, doc, hard_mask) > 10, "inside MAE vs original=%.2f" % mae(out, doc, hard_mask))
    expect_clean_metadata("hard PNG", png)

    for label, name, mae_fill_max, mae_orig_min in [
        ("hard JPEG", "hard-doc-decoupled-jpeg.jpg", 16.0, 10.0),
        ("hard WebP", "hard-doc-decoupled-webp.webp", 14.0, 10.0),
    ]:
        p = load_art(name)
        out = rgb(p)
        check(label + " dimensions", out.shape == doc.shape, "out=%s" % (out.shape,))
        out_mae = mae(out, doc, ~hard_mask)
        check(label + " outside near-identical (lossy)", out_mae < 5.0, "outside MAE=%.2f" % out_mae)
        fill_layer = np.empty_like(out)
        fill_layer[:, :] = fill
        fill_mae = mae(out, fill_layer, hard_mask)
        check(label + " inside replaced by near-fill", fill_mae < mae_fill_max, "inside MAE vs fill=%.2f (limit %.1f)" % (fill_mae, mae_fill_max))
        orig_mae = mae(out, doc, hard_mask)
        check(label + " inside differs from original", orig_mae > mae_orig_min, "inside MAE vs original=%.2f" % orig_mae)
        expect_clean_metadata(label, p)

    # ---------- Case C: decoy glyphs on JPEG with EXIF ----------
    photo_path = FIX / "photo.jpg"
    with Image.open(photo_path) as pim:
        orig_exif = len(pim.getexif())
    check("fixture photo.jpg carries EXIF (control)", orig_exif > 0, "exif tags=%d" % orig_exif)
    decoy_png = load_art("decoy-glyphs-photo-decoupled-png.png")
    orig_photo = rgb(photo_path)
    decoy = rgb(decoy_png)
    decoy_mask = mask_of(orig_photo.shape, decoy_regions)
    check("decoy PNG dimensions", decoy.shape == orig_photo.shape, "out=%s orig=%s" % (decoy.shape, orig_photo.shape))
    out_mae = mae(decoy, orig_photo, ~decoy_mask)
    check("decoy outside near-identical (JPEG decode tolerance)", out_mae < 5.0, "outside MAE=%.2f" % out_mae)
    in_mae = mae(decoy, orig_photo, decoy_mask)
    check("decoy inside heavily differs from original", in_mae > 20.0, "inside MAE vs original=%.2f" % in_mae)
    reg = decoy[decoy_mask].astype(np.float64)
    luma = 0.299 * reg[:, 0] + 0.587 * reg[:, 1] + 0.114 * reg[:, 2]
    check("decoy inside is non-trivial textured content", float(luma.std()) > 2.0,
          "inside luma mean=%.1f std=%.2f unique_rgb=%d" % (luma.mean(), luma.std(), len(np.unique(decoy[decoy_mask].reshape(-1, 3), axis=0))))
    # every 2x2..block structure? just assert the region is not a flat fill and not original
    expect_clean_metadata("decoy PNG", decoy_png)

    # ---------- Case D: interference ----------
    inter_png = load_art("interfere-doc-decoupled-png.png")
    inter = rgb(inter_png)
    inter_mask = mask_of(doc.shape, inter_regions)
    check("interfere PNG dimensions", inter.shape == doc.shape, "out=%s" % (inter.shape,))
    check("interfere outside untouched", int(np.abs(inter[~inter_mask] - doc[~inter_mask]).max()) == 0,
          "outside pixels=%d max_abs_diff=%d" % (int((~inter_mask).sum()), int(np.abs(inter[~inter_mask] - doc[~inter_mask]).max())))
    in_mae = mae(inter, doc, inter_mask)
    check("interfere inside replaced", in_mae > 10.0, "inside MAE vs original=%.2f" % in_mae)
    reg = inter[inter_mask].astype(np.float64)
    luma = 0.299 * reg[:, 0] + 0.587 * reg[:, 1] + 0.114 * reg[:, 2]
    check("interfere inside non-trivial", float(luma.std()) > 2.0, "inside luma std=%.2f unique_rgb=%d" % (luma.std(), len(np.unique(inter[inter_mask].reshape(-1, 3), axis=0))))
    expect_clean_metadata("interfere PNG", inter_png)

    # ---------- Case E: interference full-frame ----------
    inter_full_png = load_art("interfere-full-doc-decoupled-png.png")
    inter_full = rgb(inter_full_png)
    inter_full_mask = mask_of(doc.shape, inter_full_regions)
    check("interfere-full PNG dimensions", inter_full.shape == doc.shape, "out=%s" % (inter_full.shape,))
    abs_out = np.abs(inter_full[~inter_full_mask] - doc[~inter_full_mask]).sum(axis=1)
    changed_out = int((abs_out > 0).sum())
    check("interfere-full outside affected", changed_out > 1000,
          "changed outside pixels=%d approx=%.1f%%" % (changed_out, 100.0 * changed_out / max(1, int((~inter_full_mask).sum()))))
    full_mae = mae(inter_full, doc, inter_full_mask)
    check("interfere-full inside replaced", full_mae > 10.0, "inside MAE vs original=%.2f" % full_mae)
    reg_full = inter_full[inter_full_mask].astype(np.float64)
    luma_full = 0.299 * reg_full[:, 0] + 0.587 * reg_full[:, 1] + 0.114 * reg_full[:, 2]
    check("interfere-full inside non-trivial", float(luma_full.std()) > 2.0,
          "inside luma std=%.2f unique_rgb=%d" % (luma_full.std(), len(np.unique(inter_full[inter_full_mask].reshape(-1, 3), axis=0))))
    expect_clean_metadata("interfere-full PNG", inter_full_png)

    # ---------- Case F: interference standalone full-frame, zero regions ----------
    solo_png = load_art("interfere-standalone-doc-decoupled-png.png")
    solo = rgb(solo_png)
    check("interfere-standalone PNG dimensions", solo.shape == doc.shape, "out=%s" % (solo.shape,))
    diff_solo = np.abs(solo - doc).sum(axis=2)
    changed_solo = int((diff_solo > 0).sum())
    total_solo = int(doc.shape[0] * doc.shape[1])
    check("interfere-standalone whole frame affected", changed_solo > total_solo // 3,
          "changed pixels=%d/%d (%.1f%%)" % (changed_solo, total_solo, 100.0 * changed_solo / total_solo))
    solo_mae = float(np.abs(solo.astype(np.float64) - doc.astype(np.float64)).mean())
    check("interfere-standalone content preserved under light overlay", 0.5 < solo_mae < 40.0,
          "whole-frame MAE vs original=%.2f" % solo_mae)
    solo_reg = solo.reshape(-1, 3).astype(np.float64)
    solo_luma = 0.299 * solo_reg[:, 0] + 0.587 * solo_reg[:, 1] + 0.114 * solo_reg[:, 2]
    check("interfere-standalone output non-trivial", float(solo_luma.std()) > 5.0,
          "luma std=%.2f unique_rgb=%d" % (solo_luma.std(), len(np.unique(solo.reshape(-1, 3), axis=0))))
    solo_audit = RESULT["cases"]["interfereStandalone"]["audit"]
    check("interfere-standalone zero region reads and whole-frame copy",
          solo_audit["regionPixelsRead"] == 0 and solo_audit["violations"] == [] and solo_audit["outsidePixelsCopied"] == total_solo,
          "audit=%s" % json.dumps(solo_audit, ensure_ascii=False))
    expect_clean_metadata("interfere-standalone PNG", solo_png)

    # ---------- summary ----------
    print("\nSUMMARY: %d passed, %d failed" % (len(PASSES), len(FAILS)))
    if FAILS:
        print("FAILED: " + ", ".join(FAILS))
        return 1
    print("EXPORT VERIFY PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
