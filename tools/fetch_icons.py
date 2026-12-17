# -*- coding: utf-8 -*-
"""Fetch the Remix Icon SVG symbol sprite (offline build step) and emit
assets/icons.js containing only the icons DECOUPLE uses.
Usage: python tools/fetch_icons.py
Source: https://github.com/Remix-Design/RemixIcon (Apache-2.0)
"""
import json
import os
import re
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, ".cache")
SPRITE_URL = "https://raw.githubusercontent.com/Remix-Design/RemixIcon/master/fonts/remixicon.symbol.svg"
SPRITE_PATH = os.path.join(CACHE, "remixicon.symbol.svg")

NEEDED = [
    "upload-cloud-2-line", "image-add-line", "image-line", "file-image-line", "folder-open-line",
    "download-2-line", "download-cloud-2-line", "delete-bin-line", "close-line", "crop-line",
    "drag-move-2-line", "drag-move-line", "eraser-line", "grid-line", "apps-line", "contrast-line",
    "contrast-2-line", "blur-off-line", "magic-line", "sparkling-line", "link-unlink", "link-unlink-m",
    "scissors-cut-line", "shield-check-line", "shield-keyhole-line", "lock-line", "eye-line", "eye-off-line",
    "zoom-in-line", "zoom-out-line", "search-eye-line", "file-search-line", "scan-line", "scan-2-line",
    "check-line", "checkbox-circle-line", "checkbox-circle-fill", "close-circle-line", "error-warning-line",
    "information-line", "alert-line", "arrow-right-line", "arrow-left-line", "arrow-down-line", "refresh-line",
    "restart-line", "history-line", "timer-line", "wifi-off-line", "github-line", "book-open-line",
    "settings-3-line", "sliders-line", "palette-line", "layers-line", "file-list-3-line", "save-3-line",
    "delete-back-2-line", "forbidden-line", "focus-3-line", "artboard-line", "shape-line", "cursor-line",
    "checkbox-blank-line", "layout-grid-line", "paint-line", "file-download-line", "shield-line",
    "flask-line", "drag-drop-line", "stack-line", "node-tree",
]

def main():
    os.makedirs(CACHE, exist_ok=True)
    if not os.path.exists(SPRITE_PATH):
        print("downloading sprite ...", flush=True)
        req = urllib.request.Request(SPRITE_URL, headers={"User-Agent": "DECOUPLE-build/1.0"})
        with urllib.request.urlopen(req, timeout=120) as r, open(SPRITE_PATH, "wb") as f:
            f.write(r.read())
    raw = open(SPRITE_PATH, "r", encoding="utf-8").read()
    print("sprite bytes:", len(raw))
    symbols = {}
    for m in re.finditer(r'<symbol\b([^>]*)>(.*?)</symbol>', raw, re.S):
        attrs, body = m.group(1), m.group(2)
        idm = re.search(r'id="([^"]+)"', attrs)
        if not idm:
            continue
        sid = idm.group(1)
        symbols[sid] = {"attrs": attrs, "body": body.strip()}
    print("symbols parsed:", len(symbols))
    sample = list(symbols.items())[:2]
    for k, v in sample:
        print("sample:", k, v["attrs"][:120], v["body"][:80])
    resolved = {}
    missing = []
    for name in NEEDED:
        key = "ri-" + name
        # Sprite ids may omit the ri- prefix; accept both.
        cand = symbols.get(key) or symbols.get(name)
        if cand:
            resolved[name] = cand["body"]
        else:
            missing.append(name)
    print("resolved:", len(resolved), "missing:", missing)
    if missing:
        keys = list(symbols.keys())
        for name in missing:
            stem = name.replace("-line", "").replace("-fill", "")
            near = [k for k in keys if stem.split("-")[0] in k][:8]
            print("near", name, "->", near)
    icons_js = (
        "/* Remix Icon (https://remixicon.com) — Apache-2.0. Inlined offline sprite, build step: tools/fetch_icons.py */\n"
        "window.DECOUPLE_ICONS = " + json.dumps(resolved, ensure_ascii=False, indent=0) + ";\n"
    )
    out = os.path.join(ROOT, "assets", "icons.js")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(icons_js)
    print("wrote", out, len(icons_js), "bytes")

if __name__ == "__main__":
    main()
