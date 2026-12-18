/* DECOUPLE · app-export.js
 * Export module: re-encode the replacement canvas, strip metadata, verify the
 * encoded bytes, then save through the desktop bridge / File System Access API /
 * browser download.
 */
(function (root) {
  'use strict';
  var NS = root.DecoupleApp = root.DecoupleApp || {};

  NS.createExport = function (ctx) {
    'use strict';

    var state = ctx.state, els = ctx.els, Core = ctx.Core;
    var MIME = ctx.MIME, EXT = ctx.EXT;
    var nextTick = ctx.nextTick, toast = ctx.toast, announce = ctx.announce, logEvent = ctx.logEvent;
    var applyPhaseUI = ctx.applyPhaseUI, updateExportUI = ctx.updateExportUI;
    var escapeHtml = ctx.escapeHtml, formatBytes = ctx.formatBytes, ic = ctx.ic;

    function canvasToBlob(canvas, type, quality) {
      return new Promise(function (resolve, reject) {
        try {
          canvas.toBlob(function (blob) {
            if (blob) resolve(blob);
            else reject(new Error('浏览器未能完成编码'));
          }, type, quality);
        } catch (err) { reject(err); }
      });
    }

    function decodeBlobSize(blob) {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () {
          var out = { w: img.naturalWidth, h: img.naturalHeight };
          URL.revokeObjectURL(url);
          try { img.src = ''; } catch (e) { /* ignore */ }
          resolve(out);
        };
        img.onerror = function () {
          URL.revokeObjectURL(url);
          reject(new Error('导出数据无法重新解码'));
        };
        img.src = url;
      });
    }

    function buildExportName(ext) {
      var base = (state.filename || 'image').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'image';
      return base + '-decoupled.' + ext;
    }

    function renderExportResult(ok, data) {
      els.exportResult.hidden = false;
      els.exportResult.classList.toggle('is-ok', !!ok);
      if (ok) {
        els.exportResult.innerHTML =
          '<div class="er-title">' + ic('shield-check-line') + ' 已保存</div>' +
          '<div class="er-meta">文件：' + escapeHtml(data.name) + '（' + escapeHtml(formatBytes(data.bytes)) + '）</div>' +
          '<div class="er-meta">尺寸：' + data.dims.w + '×' + data.dims.h + '</div>' +
          (data.savedPath ? '<div class="er-meta">保存位置：' + escapeHtml(data.savedPath) + '</div>' : '');
      } else {
        els.exportResult.innerHTML =
          '<div class="er-title">' + ic('error-warning-line') + ' 保存失败</div>' +
          '<div>' + escapeHtml(data) + '</div>';
      }
    }

    async function exportImage() {
      if (state.phase !== 'locked' && state.phase !== 'exported') return;
      if (state.exporting) return;
      if (!state.canvasPixels || state.canvasPixels.length !== state.width * state.height * 4) {
        toast('新画布不可用，请重新导入图片', true);
        return;
      }
      state.exporting = true;
      var epoch = state.sessionEpoch;
      updateExportUI();
      var fmt = state.format;
      var mime = MIME[fmt];
      var ext = EXT[fmt];
      var name = buildExportName(ext);
      var desk = window.DECOUPLE_DESKTOP;
      var useDesktopSave = !!(desk && typeof desk.saveImage === 'function');
      var browserHandle = null;
      if (!useDesktopSave && !window.__DECOUPLE_DISABLE_SAVE_PICKER__ && typeof window.showSaveFilePicker === 'function') {
        try {
          var accept = {};
          accept[mime] = ['.' + ext];
          browserHandle = await window.showSaveFilePicker({
            suggestedName: name,
            types: [{ description: '图片', accept: accept }]
          });
        } catch (err) {
          if (err && err.name === 'AbortError') {
            state.exporting = false;
            updateExportUI();
            toast('已取消保存');
            return;
          }
          browserHandle = null;
        }
      }
      await nextTick(20);

      var exp = null;
      var savedPath = null;
      try {
        exp = document.createElement('canvas');
        exp.width = state.width;
        exp.height = state.height;
        var ectx = exp.getContext('2d');
        ectx.putImageData(new ImageData(state.canvasPixels, state.width, state.height), 0, 0);
        var blob = await canvasToBlob(exp, mime, fmt === 'png' ? undefined : state.quality / 100);
        exp.width = 0; exp.height = 0; exp = null;
        if (epoch !== state.sessionEpoch) { state.exporting = false; return; }

        var blobType = (blob.type || '').split(';')[0];
        if (blobType !== mime) throw new Error('当前浏览器不支持编码 ' + fmt.toUpperCase() + '，请换一种格式');

        var bytes = new Uint8Array(await blob.arrayBuffer());
        /* Encoders such as Chrome inject an sRGB ICC profile; strip metadata containers
         * from the freshly encoded container without touching pixel data, then rescan. */
        if (typeof Core.sanitizeEncoded === 'function') bytes = Core.sanitizeEncoded(bytes);
        blob = new Blob([bytes], { type: mime });
        var scan = Core.scanMetadata(bytes);
        if (!scan.clean) throw new Error('图片编码校验未通过，请换一种格式重试');

        var dims = await decodeBlobSize(blob);
        if (dims.w !== state.width || dims.h !== state.height) {
          throw new Error('导出图尺寸不一致：' + dims.w + '×' + dims.h);
        }

        if (useDesktopSave) {
          var saved = await desk.saveImage({ filename: name, bytes: bytes });
          if (epoch !== state.sessionEpoch) { state.exporting = false; return; }
          if (!saved || saved.canceled) {
            state.exporting = false;
            updateExportUI();
            toast('已取消保存');
            return;
          }
          if (saved.error) throw new Error('桌面端保存失败：' + saved.error);
          savedPath = saved.savedPath || null;
        } else if (browserHandle) {
          var writable = await browserHandle.createWritable();
          await writable.write(blob);
          await writable.close();
          if (browserHandle.name) name = browserHandle.name;
        } else {
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = name;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        }

        state.lastExport = { format: fmt, bytes: blob.size, name: name, scan: scan, dims: dims, savedPath: savedPath };
        state.exporting = false;
        state.phase = 'exported';
        renderExportResult(true, state.lastExport);
        logEvent('保存成功 · ' + fmt.toUpperCase() + ' · ' + formatBytes(blob.size) + ' · ' + dims.w + '×' + dims.h + ' · 元数据=CLEAN');
        applyPhaseUI();
        if (useDesktopSave) toast('已保存：' + name);
        else toast('已保存');
        announce('已保存。');
      } catch (err) {
        if (exp) { exp.width = 0; exp.height = 0; }
        if (epoch !== state.sessionEpoch) { return; }
        state.exporting = false;
        renderExportResult(false, err && err.message ? err.message : '未知错误');
        logEvent('保存失败 · ' + (err && err.message ? err.message : '未知错误'));
        toast('保存失败：' + (err && err.message ? err.message : '未知错误'), true);
        updateExportUI();
      }
    }

    return { exportImage: exportImage };
  };
})(window);
