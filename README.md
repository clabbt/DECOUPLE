# DECOUPLE

> 给图片打上适当的马赛克，让他人与 AI 都很难从图片本身反推出被打码的内容。

DECOUPLE 是一个 **Windows 便携版图片马赛克软件**：免安装、全程本地处理、不联网、不上传、无遥测，不改写原文件。提供单文件便携版与解压即用的 zip 版。

![DECOUPLE 界面](docs/screenshot.png)

## 功能

- **遮挡** / **智能马赛克** 两种基础打码方式。
- **强化干扰**：独立可选项，可单独使用或叠加在任意基础方式上；支持 **透明度 0–100%**，范围可选 **选区** 或 **全画面**。不框选时勾选强化干扰会自动切到全画面，可直接开始打码。
- **内置示例图片**：首页点击「使用示例图片」即可载入测试文档图（`doc.png`）试用全部流程。
- **导出清洗**：保存前整体重编码并清除 EXIF / GPS / 缩略图等附加数据，校验通过才写盘；精确保留的容器块见[导出元数据白名单](#导出元数据白名单)。
- **后台处理**：大图打码在 Web Worker 中执行，处理期间界面保持响应，可点击「取消处理」返回框选；Worker 不可用时自动回退到主线程的可让出分段管线，进度条按阶段更新，同样支持取消。
- **极简界面**：只保留完成打码所需的最少选项。
- **快速启动**：内置示例脚本按需加载；单文件便携版首次自解压后复用缓存，zip 版解压一次即可直接启动。
- 支持导入 PNG / JPEG / WebP / GIF / BMP / AVIF（动图取首帧），导出 PNG / JPEG / WebP。

| 强化干扰界面 | 全画面干扰效果 |
| --- | --- |
| ![强化干扰](docs/interference-ui.png) | ![全画面干扰](docs/interference-full.png) |

## 下载与运行

从本仓库的 **Releases** 下载最新便携版（Windows x64，免安装、无需管理员权限）：

- `DECOUPLE-1.2.3-portable.exe`（约 104 MB）：单文件便携版，双击运行。首次启动会自解压到系统临时目录（约 7–8 秒），之后直接复用缓存，二次启动约 0.4 秒。
- `DECOUPLE-1.2.3-win-x64.zip`（约 146 MB）：zip 解压版，解压后直接运行 `DECOUPLE.exe`，无需每次自解压，实测启动约 0.3 秒。

使用说明：

- 保存图片时会先弹出系统「另存为」窗口（窗口会自动置前），自行选择保存目录与文件名；保存完成后界面会显示实际保存位置。在浏览器中打开且浏览器支持时，同样会弹出保存位置选择窗口。
- 未做代码签名，Windows 可能弹出 SmartScreen 提示，选择「更多信息 → 仍要运行」。
- 单文件便携版的缓存位于 `%TEMP%\DECOUPLE-<版本>-<内容哈希>`；不需要时可直接删除 exe 与对应缓存目录。不写注册表、不安装服务。
- 单文件便携版与 zip 均超过 GitHub 单文件 100 MB 限制，因此不放入 Git 仓库，而是作为 Release 附件发布。

## 使用

1. **选图**：点击或拖入图片；也可以点击「使用示例图片」直接载入内置测试图。
2. **框选**：在画布上拖动框出要打码的区域，可框多个；可调整边缘扩展、移动、缩放、删除。
3. **打码方式**：
   - `遮挡`：纯色或噪点覆盖。
   - `智能马赛克`：颗粒大小、质感可选色块 / 字符 / 纹理。
   - `强化干扰`：独立勾选，可单独使用或叠加在遮挡或智能马赛克上；透明度 0–100%；范围可选「选区」或「全画面」。没有框选时勾选强化干扰会自动使用「全画面」，无需框选即可直接开始打码；遮挡/智能马赛克只在存在框选区域时生效。
4. **开始打码**：点击一次进入确认态，再点一次执行；执行后框选与参数锁定。处理在后台线程进行，期间「重新开始」按钮变为「取消处理」，点击可中止并保留当前框选。
5. **保存图片**：选择 PNG / JPEG / WebP，JPEG/WebP 可调质量，点击保存后弹出系统「另存为」。

**重新开始** 会清空当前会话。

## 隐私与边界

- **本地离线**：不发起网络请求，不加载 CDN，不含更新检查与遥测。
- **原文件只读**：不覆盖、不删除原文件。
- **内存控制**：导入后只保留一份工作副本（上限 128 MB / 40 MP）。打码时把工作副本复制给后台 Worker；Worker **原地处理**自己那份拷贝——只清零区域像素（只写不读），区域外像素保持原样，该缓冲直接作为结果画布交回，因此处理期最多同时存在主线程副本与 Worker 副本两份全幅像素缓冲（40 MP 约 320 MB），不再分配第三份零填充画布。主线程副本仅在移交成功后清零释放，取消或失败时保持完整，可继续编辑。强化干扰盒式模糊改用滑动窗口，复杂度从 O(w·h·r) 降为 O(w·h)，并复用 2 个 Float32 场缓冲（原先 3 个，40 MP 全画面下峰值再减少约 160 MB）；2000×1200 基准下半径 1/3/8 分别约 1.4×/3.0×/6.4× 提速。重新开始或更换图片会清空全部会话缓冲与离屏缓存。
- **导出清洗**：导出前清理编码附加信息，并要求校验通过、解码尺寸一致后才写盘。

### 导出元数据白名单

导出时先由浏览器编码器重新编码整张画布，再由 `js/core/metadata.js` 的 `sanitizeEncoded()` 只保留下列结构块/段，然后用 `scanMetadata()` 复扫；任何被标记项都会使导出失败。像素数据不做二次处理。

| 格式 | 保留（结构/颜色/显示所需） | 删除或视为不 CLEAN |
| --- | --- | --- |
| PNG | `IHDR` `PLTE` `IDAT` `IEND` `tRNS` `sRGB` `gAMA` `cHRM` `pHYs` `bKGD` `sBIT` `cICP` `mDCV` `cLLI` | `eXIf`、`tEXt` / `zTXt` / `iTXt`（含 XMP）、`iCCP`、`tIME`、其他未知块、`IEND` 之后尾随字节；缺少 `IEND` 或块越界记为 `truncated` |
| JPEG | `SOI` / `EOI`、`APP0`（仅 `JFIF\0`）、`DQT` / `DHT` / `SOF*` / `DRI` / `SOS` 及扫描数据等非 APP/COM 段 | `APP0`（非 JFIF）、`APP1`–`APP15`（EXIF / GPS / XMP / ICC / IPTC / Adobe 等）、`COM` 注释、`EOI` 之后尾随字节；没有 `EOI` 记为 `truncated` |
| WebP | `VP8 ` `VP8L` `VP8X` `ALPH` `ANIM` `ANMF`；清洗时清除 `VP8X` 中 ICC(`0x20`) / EXIF(`0x08`) / XMP(`0x04`) 标志位并重写 RIFF 长度 | `EXIF`、`XMP `、`ICCP`、其他未知块、RIFF 声明长度之后的尾随字节；RIFF 声明长度大于实际文件记为 `truncated` |

- 扫描器会因以下任一标志判定不 CLEAN：`exif`、`gps`、`xmp`、`thumbnail`、`text`、`comment`、`icc`、`time`、`unknownApp`、`trailingBytes`、`truncated`。
- `pHYs` 仅描述 DPI / 物理尺寸，`cICP` / `mDCV` / `cLLI` 为 HDR 颜色描述信息，均不含个人数据，因此保留。JPEG 的 `APP14/Adobe` 与所有 ICC 段会被删除；画布导出统一为 sRGB，不受影响。

### 核心 API 与像素网格

`js/core/pipeline.js` 导出的 `normalizeRegions(regions, width, height)` 是区域归一化的唯一定义：非正宽高视为无效矩形并丢弃，越界部分裁切到画布内，坐标与宽高使用 `Math.round` 对齐到整数像素边界。`buildOutsideOnlyPixels()`（及异步版）、`zeroRegionsInPlace()`、`decouplePixels()`（及异步版）共用这套规则，因此小数矩形会向最近整数像素对齐，不保留亚像素精度；直接调用核心 API 且需要亚像素几何时，请自行对齐后再传入。Worker 快路径 `zeroRegionsInPlace()` 只对归一化后的区域做原地清零（只写不读），产出与复制路径逐字节一致的画布，并记录同样的 `outsidePixelsCopied` / `outsideSegmentsRead` 审计计数。

**限制（如实说明）：**

1. 不是加密工具；拿到原图仍可看到内容，本工具不保护原图泄露。
2. 需要人工框选要保护的区域（仅「全画面强化干扰」可免框选）；漏框的内容不在保护范围内。
3. 不防图片之外的上下文/语义推断；背景足以锁定身份时请扩大框选或不发布。
4. 不保证对所有模型、工具或人工判读都有效；强化干扰仅作为额外一层，不应当作唯一防线。
5. 不承诺系统级物理擦除（页面文件、GPU 缓存、进程转储、截图/录屏不在范围内）。
6. JPEG/WebP 为有损编码，会改变整张图（包括框外）的像素；需要框外逐像素一致时请导出 PNG。
7. 目前仅支持 Windows x64；未做代码签名与自动更新。

## 从源码构建

需要 Node.js ≥ 22.12（`@electron/asar` 4 的引擎要求，已写入 `package.json` 的 `engines.node`，构建脚本在版本过低时直接报错）与 pnpm；Windows 构建使用 Electron 44.13.2 + electron-builder 26.18.1。`package.json` 的 `pnpm.overrides` 将 `@electron/asar` 升到 4.3.4，并把构建链中的 `minimatch` / `tar` / `glob` / `semver` 固定到已修复版本，`pnpm audit` 当前为 0 告警（构建工具仅作为 devDependencies，不进入应用包）。

```bash
pnpm install
node node_modules/electron/install.js   # 若 Electron 二进制未随依赖下载
node tools/build-worker.cjs             # 修改 js/core 后重新生成 assets/core-worker-source.js
pnpm run build:win
```

构建产物输出到 `dist/`（`DECOUPLE-1.2.3-portable.exe`、`DECOUPLE-1.2.3-win-x64.zip` 与 `dist/win-unpacked/`）。`tools/build-win.cjs` 会先输出到系统临时目录再复制到 `dist/`；构建期间会把便携版 NSIS 模板临时改为可复用解压缓存，结束后恢复。开发态运行：

```bash
pnpm start
```

### 代码签名与发布前检查

默认构建关闭自动签名发现（`CSC_IDENTITY_AUTO_DISCOVERY=false`），因此便携版和 zip 内载荷均未签名，Windows SmartScreen 会提示未知发布者。正式分发前需自备 OV/EV 代码签名证书，并设置环境变量后重新构建：

```bash
CSC_LINK="path/to/certificate.p12" CSC_KEY_PASSWORD="..." CSC_IDENTITY_AUTO_DISCOVERY=true pnpm run build:win
```

本仓库不包含证书，也未在 CI 中签名；签名属于发行环节，不影响应用自身的处理与导出正确性。依赖 override 需要在每次升级 `electron-builder` 后复核，发布前运行：

```bash
npm run preflight          # Node 版本、Worker 包同步、单测、pnpm audit，并打印当前 override 清单
npm run preflight:full     # 在上述检查后再打包并跑桌面冒烟
npm run bench:blur         # 盒式模糊半径 1/3/8 的新旧耗时与精度对照
```

## 测试

```bash
# 核心 / 保存策略 / Worker 包单元测试（Node，37 项）
npm test

# 依赖审计（含构建链 devDependencies；当前 0 告警）
pnpm audit

# Worker 包与 js/core 同步检查（修改 js/core 后先运行 node tools/build-worker.cjs）
node tools/build-worker.cjs --check

# 生成测试夹具（需要 Pillow；含 large.png 2400×1600 压力测试图）
python tests/make_fixtures.py

# 真实 Chrome 无头 E2E（脚本会自动拉起 Chrome，且不启用 --allow-file-access-from-files，按严格 file:// 源验证；也可用 E2E_CDP_PORT 连接已启动的调试实例）
node tests/e2e.cjs

# 导出文件像素级复核（需要 Pillow + numpy）
python tests/verify_exports.py

# 桌面冒烟：开发态（node_modules/electron）或真实 exe
DECOUPLE_DEV=1 node tests/desktop-smoke.cjs
DECOUPLE_EXE="path/to/DECOUPLE-1.2.3-portable.exe" node tests/desktop-smoke.cjs
```

本地修复版验证结果（2026-12-18）：依赖审计 `pnpm audit` 0 告警；单元测试 37/37 通过（core 27、save-policy 3、worker 7，含原地交接、异步管线逐字节一致性、单调进度与滑动窗口模糊精度）；浏览器 E2E PASS（严格 `file://`，18 张截图、16 个文件，覆盖 Worker 主路径、字形 OffscreenCanvas、取消处理、主线程回退进度 `50→52→58→78→86→90` 与主线程取消、Worker 崩溃与预检回退、纹理/噪点/透明度 0、让出期取消与旧任务竞态、42 MP 超限导入、锁定态重导入、进度条单调）；导出复核 45/45 通过；2400×1600 全画面强化干扰在 Worker 中约 0.19 秒，期间主线程求值延迟最大 4 ms；编辑态拖动选框 8 步只重建底图缓存 0 次、命中 10 次；Worker 与主线程输出逐字节一致。盒式模糊基准 `npm run bench:blur`（2000×1200）显示半径 1/3/8 的耗时由 41.9/71.2/140.1 ms 降至 30.0/23.6/21.8 ms（约 1.4×/3.0×/6.4× 提速，最大数值差低于 1e-4）。桌面冒烟：开发态（Electron 44.13.2）、`dist/win-unpacked` 与单文件便携版均 PASS（`engine=worker`，PNG 54520 B / JPEG 44732 B，框内读取 0、违规 0，原文件 SHA256 不变）。

## 项目结构

```text
index.html            单页界面
assets/               样式、图标、内置示例图、交互模块（app.js / app-canvas.js / app-engine.js / app-export.js）与生成的 Worker 源码（core-worker-source.js）
js/core/              纯本地图像处理与导出清洗（UMD，可在 Node 中直接测试）；worker-bootstrap.js 为 Worker 入口
desktop/              Electron 主进程、preload 与保存路径策略
tests/                核心/保存策略/Worker 单元测试、E2E、像素复核与桌面冒烟
tools/                图标生成、Worker 包生成、Windows 便携版构建包装、发布前检查与盒式模糊基准
docs/                 界面截图
```

Web Worker 说明：`assets/app-engine.js` 在运行时把 `window.DECOUPLE_WORKER_SOURCE`（由 `tools/build-worker.cjs` 从 `js/core/` 生成的字符串）包装成 Blob URL 再创建 Worker，因此在 `file://` 下无需放宽 CORS 即可工作。Worker 收到工作副本的拷贝后原地清零区域像素并直接复用该缓冲（不再分配第二份画布），通过 transferable buffer 交回结果。字形（glyphs）质感在 Worker 中使用 OffscreenCanvas 2D 渲染；缺少 OffscreenCanvas 或 Worker 启动失败时自动回退到主线程。主线程回退使用 `js/core/pipeline.js` 的异步生成器驱动（`buildOutsideOnlyPixelsAsync` / `decouplePixelsAsync`），每完成一个行切片或阶段就让出事件循环并上报进度，因此进度条不会跳步，处理中取消同样生效。前端交互按职责拆分为 `assets/app.js`（状态/界面/导入/事件）、`assets/app-canvas.js`（离屏底图缓存与指针框选）、`assets/app-engine.js`（Worker 与主线程引擎）、`assets/app-export.js`（编码清洗与保存）。

桌面壳安全：`contextIsolation` + `sandbox` + `nodeIntegration:false`，只加载本地 `index.html`，禁止新窗口与外部导航；保存图片走窄 IPC（校验来源页、文件名、扩展名与大小），由主进程弹出原生「另存为」写盘。

## 许可

[MIT](LICENSE)

- 界面线性图标来自 [Remix Icon](https://remixicon.com/)（Apache-2.0，已内联离线使用）。
- 视觉风格参考 [NovusGFX/retro-design-system · 51-duotone-poster](https://novusgfx.github.io/retro-design-system/styles/51-duotone-poster/index.html)。
- 桌面壳 [Electron](https://www.electronjs.org/)，打包 [electron-builder](https://www.electron.build/)。
