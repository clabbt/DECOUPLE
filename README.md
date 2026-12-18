<div align="right">
  <b>简体中文</b> | <a href="README.en.md">English</a>
</div>

# DECOUPLE

[![下载 Windows 版](https://img.shields.io/badge/download-Windows%20x64-blue)](https://github.com/clabbt/DECOUPLE/releases/latest)
[![官网](https://img.shields.io/badge/website-clabbt.github.io%2FDECOUPLE-e6392e)](https://clabbt.github.io/DECOUPLE/)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![离线运行](https://img.shields.io/badge/network-offline-brightgreen)](#边界)
[![GitHub stars](https://img.shields.io/github/stars/clabbt/DECOUPLE?style=flat&logo=github&label=stars)](https://github.com/clabbt/DECOUPLE/stargazers)

给图片打码的小工具。框出不想让人看到的地方，打上马赛克或遮挡，再叠一层干扰，增加从图片里反推内容的难度。图片只在本地处理，不联网，也不修改原文件。

Windows 便携版，解压或双击即可使用。

![DECOUPLE 界面](docs/screenshot.png)

## 功能

- 遮挡和智能马赛克两种打码方式；智能马赛克可选色块、字符、纹理。
- 强化干扰可单独使用，也可叠加在打码上；范围可选选区或全画面，透明度可调。
- 可框多个区域，框完还能调整边缘、移动、缩放、删除。
- 内置示例图，打开就能试。
- 导出 PNG / JPEG / WebP；保存前重新编码整张图，清掉 EXIF、GPS、缩略图等附加信息。
- 导入支持 PNG / JPEG / WebP / GIF / BMP / AVIF（动图取第一帧）。
- 大图在后台线程处理，处理期间界面仍可操作，支持取消。

| 强化干扰界面 | 全画面干扰效果 |
| --- | --- |
| ![强化干扰](docs/interference-ui.png) | ![全画面干扰](docs/interference-full.png) |

## 适合用来做什么

- 发截图、表单、票据或文档前，遮住姓名、证件号、手机号、地址、签名等不想公开的信息。
- 分享聊天记录、后台截图、工单片段前，把不该外传的部分框掉。
- 不想只糊一块，就再叠一层强化干扰，降低被他人或 AI 从图片本身反推内容的可能。

## 下载与运行

从 [Releases](https://github.com/clabbt/DECOUPLE/releases/latest) 下载 Windows x64 版本，也可以打开[官网](https://clabbt.github.io/DECOUPLE/)查看介绍和下载入口：

- 单文件 exe：双击运行。首次会自解压到临时目录，之后启动更快。
- zip 版：解压后运行 `DECOUPLE.exe`。

保存时会弹出系统「另存为」，由你决定存到哪。未做代码签名，Windows 可能提示 SmartScreen。便携版的临时缓存放在系统临时目录，删掉 exe 和对应缓存即可清理；不写注册表，也不装服务。安装包较大，只作为 Release 附件发布。

## 使用

1. 选图，或点「使用示例图片」。
2. 在画布上框出要保护的区域，可以框多个。
3. 选择遮挡、智能马赛克或强化干扰；干扰也可以不用框选，直接作用在全画面。
4. 点开始，再确认一次。处理中可点「取消处理」回到框选。
5. 选格式保存，在「另存为」里决定最终位置。

「重新开始」会清空当前会话。

## 大概怎么做的

图片只在本地处理。框选区域会先对齐到整数像素；框内做遮挡、马赛克或干扰，框外保持原样，原文件也不动。

强化干扰是在选区或全画面上叠噪声和模糊，从残余背景反推内容会更难。它只是补充的一层，不能代替把内容完整框住。

导出时会重新编码整张图，并清掉 EXIF、GPS、XMP、注释、缩略图等元数据。校验通过才写盘。

处理优先放在后台线程。环境不支持时退回主线程分段跑，进度和取消仍然可用。

## 边界

- 本地离线，不加载 CDN，没有更新检查和遥测。
- 原文件只读，不覆盖、不删除。
- 不是加密工具。拿到原图的人仍然能看到内容。
- 除了全画面干扰，其他方式都需要先框出要保护的区域；漏框的内容不在保护范围内。
- 不管图片之外的上下文和语义推断。背景足以认出人时，请扩大框选或别发。
- 不保证对所有模型和人工判读都有效。
- JPEG / WebP 是有损格式，会改变整张图；需要框外像素不变就导出 PNG。
- 目前只支持 Windows x64，未签名，也没有自动更新。

## 从源码构建

需要 Node.js 22.12+ 和 pnpm：

```bash
pnpm install
pnpm run build:win
```

产物在 `dist/`。开发运行 `pnpm start`。正式分发建议配置代码签名证书。

## 测试

`package.json` 里有单元测试、端到端测试、导出复核和桌面冒烟测试的脚本，`tests/` 下有对应实现。

## 最近改了什么

- 大图处理挪到后台，界面不再跟着卡，进度分阶段更新，也能中途取消。
- 处理时少占一份全图缓冲，干扰模糊改成线性复杂度，框选拖动用离屏缓存。
- 导出元数据检查更严，格式不对会直接失败，不会写出半张图。
- 前端拆成几个模块，后面改起来没那么乱。
- 依赖升级到没有已知漏洞的版本，补了单元测试、端到端测试和发布前检查。

## 支持

如果 DECOUPLE 对你有帮助，欢迎点个 Star，或分享给需要的人。

## 许可

[MIT](LICENSE)

- 图标来自 [Remix Icon](https://remixicon.com/)（Apache-2.0，离线内联）。
- 视觉风格参考 [NovusGFX/retro-design-system · 51-duotone-poster](https://novusgfx.github.io/retro-design-system/styles/51-duotone-poster/index.html)。
- 桌面壳 [Electron](https://www.electronjs.org/)，打包 [electron-builder](https://www.electron.build/)。
