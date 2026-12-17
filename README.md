# DECOUPLE

> 给图片打上适当的马赛克，让他人与 AI 都很难从图片本身反推出被打码的内容。

DECOUPLE 是一个 **Windows 便携版图片马赛克软件**：免安装、全程本地处理、不联网、不上传、无遥测，不改写原文件。提供单文件便携版与解压即用的 zip 版。

![DECOUPLE 界面](docs/screenshot.png)

## 功能

- **遮挡** / **智能马赛克** 两种基础打码方式。
- **强化干扰**：独立可选项，可单独使用或叠加在任意基础方式上；支持 **透明度 0–100%**，范围可选 **选区** 或 **全画面**。不框选时勾选强化干扰会自动切到全画面，可直接开始打码。
- **内置示例图片**：首页点击「使用示例图片」即可载入测试文档图（`doc.png`）试用全部流程。
- **导出清洗**：保存前整体重编码并清除 EXIF / GPS / 缩略图等附加数据，校验通过才写盘。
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
4. **开始打码**：点击一次进入确认态，再点一次执行；执行后框选与参数锁定。
5. **保存图片**：选择 PNG / JPEG / WebP，JPEG/WebP 可调质量，点击保存后弹出系统「另存为」。

**重新开始** 会清空当前会话。

## 隐私与边界

- **本地离线**：不发起网络请求，不加载 CDN，不含更新检查与遥测。
- **原文件只读**：不覆盖、不删除原文件。
- **内存控制**：导入后只保留一份工作副本；打码时工作副本被覆写并释放，只保留结果画布；重新开始或更换图片会清空会话。
- **导出清洗**：导出前清理编码附加信息，并要求校验通过、解码尺寸一致后才写盘。

**限制（如实说明）：**

1. 不是加密工具；拿到原图仍可看到内容，本工具不保护原图泄露。
2. 需要人工框选要保护的区域（仅「全画面强化干扰」可免框选）；漏框的内容不在保护范围内。
3. 不防图片之外的上下文/语义推断；背景足以锁定身份时请扩大框选或不发布。
4. 不保证对所有模型、工具或人工判读都有效；强化干扰仅作为额外一层，不应当作唯一防线。
5. 不承诺系统级物理擦除（页面文件、GPU 缓存、进程转储、截图/录屏不在范围内）。
6. JPEG/WebP 为有损编码，会改变整张图（包括框外）的像素；需要框外逐像素一致时请导出 PNG。
7. 目前仅支持 Windows x64；未做代码签名与自动更新。

## 从源码构建

需要 Node.js ≥ 22 与 pnpm；Windows 构建使用 Electron 44.7.0 + electron-builder。

```bash
pnpm install
node node_modules/electron/install.js   # 若 Electron 二进制未随依赖下载
pnpm run build:win
```

构建产物输出到 `dist/`（`DECOUPLE-1.2.3-portable.exe`、`DECOUPLE-1.2.3-win-x64.zip` 与 `dist/win-unpacked/`）。`tools/build-win.cjs` 会先输出到系统临时目录再复制到 `dist/`；构建期间会把便携版 NSIS 模板临时改为可复用解压缓存，结束后恢复。开发态运行：

```bash
pnpm start
```

## 测试

```bash
# 核心单元测试（Node，17 项）
node tests/core.test.js

# 生成测试夹具（需要 Pillow）
python tests/make_fixtures.py

# 真实 Chrome 无头 E2E（需先启动带 --remote-debugging-port=9333 的 Chrome，见 tests/e2e.cjs）
E2E_CDP_PORT=9333 node tests/e2e.cjs

# 导出文件像素级复核（需要 Pillow + numpy）
python tests/verify_exports.py

# 便携版真机冒烟（真实 exe + CDP）
DECOUPLE_EXE="path/to/DECOUPLE-1.2.3-portable.exe" node tests/desktop-smoke.cjs
```

1.2.3 版本验证结果：核心单元测试 17/17 通过；浏览器 E2E PASS（17 张截图、16 个文件）；导出复核 45/45 通过；单文件便携版真机冒烟 PASS（导出 PNG 54520 B / JPEG 44732 B，框内读取 0、违规 0）。启动实测：单文件便携版首次 7.6 秒、缓存后 0.41 秒；zip 解压版 0.28–0.30 秒（1.2.2 单文件版每次启动约 6.5–7.7 秒）。

## 项目结构

```text
index.html            单页界面
assets/               样式、图标、内置示例图与交互逻辑
js/core/              纯本地图像处理与导出清洗（UMD，可在 Node 中直接测试）
desktop/              Electron 主进程与 preload
tests/                核心测试、E2E、像素复核与桌面冒烟
tools/                图标生成、Windows 便携版构建包装
docs/                 界面截图
```

桌面壳安全：`contextIsolation` + `sandbox` + `nodeIntegration:false`，只加载本地 `index.html`，禁止新窗口与外部导航；保存图片走窄 IPC（校验来源页、文件名、扩展名与大小），由主进程弹出原生「另存为」写盘。

## 许可

[MIT](LICENSE)

- 界面线性图标来自 [Remix Icon](https://remixicon.com/)（Apache-2.0，已内联离线使用）。
- 视觉风格参考 [NovusGFX/retro-design-system · 51-duotone-poster](https://novusgfx.github.io/retro-design-system/styles/51-duotone-poster/index.html)。
- 桌面壳 [Electron](https://www.electronjs.org/)，打包 [electron-builder](https://www.electron.build/)。
