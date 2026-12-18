<div align="right">
  <a href="README.md">简体中文</a> | <b>English</b>
</div>

# DECOUPLE

[![Download for Windows](https://img.shields.io/badge/download-Windows%20x64-blue)](https://github.com/clabbt/DECOUPLE/releases/latest)
[![Website](https://img.shields.io/badge/website-clabbt.github.io%2FDECOUPLE-e6392e)](https://clabbt.github.io/DECOUPLE/)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Offline](https://img.shields.io/badge/network-offline-brightgreen)](#boundaries)
[![GitHub stars](https://img.shields.io/github/stars/clabbt/DECOUPLE?style=flat&logo=github&label=stars)](https://github.com/clabbt/DECOUPLE/stargazers)

A small tool for redacting images. Box out the parts you don't want people to see, apply a mosaic or cover, then add a layer of interference to make it harder to infer the hidden content from the image. Images are processed locally only; nothing goes online, and original files are never modified.

A portable Windows app: unzip it or double-click the executable, and it is ready to use.

![DECOUPLE interface](docs/screenshot.png)

## Features

- Two redaction methods: Cover and Smart mosaic. Smart mosaic offers color blocks, characters, or textures.
- Reinforced interference can be used on its own or layered on top of redaction; it can cover the selected regions or the whole image, and its opacity is adjustable.
- Draw multiple regions, then adjust their edges, move, resize, or delete them.
- A built-in sample image lets you try it right after opening the app.
- Export to PNG / JPEG / WebP. Before saving, the whole image is re-encoded to strip EXIF, GPS, thumbnails, and other attached metadata.
- Import supports PNG / JPEG / WebP / GIF / BMP / AVIF (animated images use the first frame).
- Large images are processed on a background thread, so the interface stays usable while processing and the work can be cancelled.

| Reinforced interference UI | Full-image interference result |
| --- | --- |
| ![Reinforced interference](docs/interference-ui.png) | ![Full-image interference](docs/interference-full.png) |

## What people use it for

- Sharing screenshots, forms, receipts, or documents without exposing names, ID numbers, phone numbers, addresses, or signatures.
- Redacting chat logs, dashboards, or ticket snippets before passing them on.
- Adding reinforced interference when a plain mosaic does not feel like enough, making it harder for people or AI to infer the hidden content from the image itself.

## Download and run

From [Releases](https://github.com/clabbt/DECOUPLE/releases/latest), download the Windows x64 build &mdash; or open the [website](https://clabbt.github.io/DECOUPLE/) for an overview and download links:

- Single-file exe: double-click to run. On first launch it extracts to a temporary directory; later launches are faster.
- Zip: unzip it and run `DECOUPLE.exe`.

When saving, the system Save As dialog opens so you decide where the file goes. The build is not code-signed, so Windows may show a SmartScreen warning. The portable app keeps its temporary cache in the system temp directory; delete the executable and the matching cache to clean up. It writes no registry entries and installs no services. The packages are large, so they are published only as Release assets.

## Usage

1. Choose an image, or click "Use sample image".
2. Draw boxes on the canvas around the areas to protect. You can draw several.
3. Choose Cover, Smart mosaic, or Reinforced interference. Interference can also be applied to the whole image without drawing a box.
4. Click Start and confirm once more. While processing, you can click "Cancel processing" to go back to selecting regions.
5. Choose a format and save; pick the final location in the Save As dialog.

"Start over" clears the current session.

## How it works

Images are processed locally only. Selected regions are first snapped to whole pixels; inside each region the content is covered, mosaicked, or interfered with, while everything outside stays unchanged. The original file is not touched.

Reinforced interference overlays noise and blur on the selection or the whole image, making it harder to infer content from the remaining background. It is only an extra layer; it cannot replace covering the sensitive content completely.

On export, the entire image is re-encoded and metadata such as EXIF, GPS, XMP, comments, and thumbnails is removed. The file is written only after validation passes.

Processing prefers a background thread. Where the environment does not support it, it falls back to running in stages on the main thread, with progress and cancellation still available.

## Boundaries

- Local and offline: no CDNs, no update checks, no telemetry.
- Original files are read-only: never overwritten or deleted.
- Not an encryption tool. Anyone with the original image can still see its contents.
- Except for full-image interference, every method requires you to first box the area to protect; anything outside the selection is not protected.
- Does not account for context or semantic inference outside the image. If the background alone is enough to identify someone, expand the selection or don't share the image.
- No guarantee of effectiveness against all models or human interpretation.
- JPEG / WebP are lossy formats and change the whole image; export PNG if pixels outside the selection must stay unchanged.
- Currently Windows x64 only, unsigned, and with no auto-update.

## Build from source

Requires Node.js 22.12+ and pnpm:

```bash
pnpm install
pnpm run build:win
```

Output goes to `dist/`. For development, run `pnpm start`. For public distribution, configuring a code-signing certificate is recommended.

## Tests

`package.json` contains scripts for unit tests, end-to-end tests, export verification, and the desktop smoke test; their implementations live in `tests/`.

## Recent changes

- Large-image processing moved to the background, so the interface no longer stutters; progress updates in stages and work can be cancelled midway.
- Processing holds one fewer full-image buffer, interference blur is now linear-time, and region dragging uses an off-screen cache.
- Export metadata checks are stricter: a malformed format fails outright instead of writing half an image.
- The front end was split into several modules, making future changes less messy.
- Dependencies were upgraded to versions without known vulnerabilities, and unit tests, end-to-end tests, and a pre-release check were added.

## Support

If DECOUPLE helps you, consider starring the repo or sharing it with someone who needs it.

## License

[MIT](LICENSE)

- Icons from [Remix Icon](https://remixicon.com/) (Apache-2.0, inlined for offline use).
- Visual style inspired by [NovusGFX/retro-design-system · 51-duotone-poster](https://novusgfx.github.io/retro-design-system/styles/51-duotone-poster/index.html).
- Desktop shell: [Electron](https://www.electronjs.org/); packaging: [electron-builder](https://www.electron.build/).
