/* DECOUPLE — app.js
 * Local-only image de-identification workbench (shell: state, UI chrome, import,
 * events, diagnostics). Canvas preview lives in app-canvas.js, the Worker/main-thread
 * processing engine in app-engine.js, and encoding/saving in app-export.js.
 *
 * Data contract:
 *  - The single working copy (state.workPixels) is the only full-image buffer during editing.
 *  - Workers receive a copy and zero-fill region pixels in place (write-only) so the
 *    copy itself becomes the replacement canvas; main-thread fallback copies ONLY
 *    outside-region segments into a new zero-filled canvas.
 *  - Decoy/pixelate/interference/fill operate ONLY on the replacement canvas.
 *  - On success the main-thread work copy is overwritten (zero-filled) and released;
 *    on cancel/failure it stays intact so editing can resume.
 *  - Export re-encodes the replacement canvas and rescans the emitted bytes.
 */
(function () {
  'use strict';

  var Core = window.Decouple || {};
  var ICONS = window.DECOUPLE_ICONS || {};
  var PARAMS_VERSION = 'v1.1';
  var MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
  var EXT = { png: 'png', jpeg: 'jpg', webp: 'webp' };
  var STEP_ORDER = ['import', 'select', 'params', 'handoff', 'export'];
  var MODE_LABEL = { hard: '遮挡', decoy: '智能马赛克' };
  /* Import guards: a decoded 40 MP image already needs ~160 MB per pixel buffer,
   * and the handoff/export path holds several such buffers at once. */
  var MAX_IMAGE_BYTES = 128 * 1024 * 1024;
  var MAX_IMAGE_PIXELS = 40 * 1000 * 1000;
  var MIN_REGION_SIZE = 4;
  var SUPPORTED_MIME = {
    'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif'
  };

  function $(id) { return document.getElementById(id); }

  var els = {};
  var toastTimer = null;
  var uploadObjUrl = null;

  var state = {
    phase: 'idle', /* idle | editing | processing | locked | exported | error */
    filename: '', size: 0, formatLabel: '', width: 0, height: 0,
    meta: null,
    workPixels: null,   /* the single working copy; released at handoff */
    canvasPixels: null, /* replacement canvas pixels after handoff */
    regions: [],
    selected: -1,
    margin: 2,
    mode: 'hard',
    interference: false,
    interferenceFull: false,
    fill: 'solid',
    color: [26, 26, 58],
    blockSize: 12,
    decoyType: 'blocks',
    alpha: 8,
    scale: 4,
    blur: 1,
    format: 'png',
    quality: 92,
    confirmPending: false,
    audit: null,
    processResult: null,
    lastRun: null,
    lastExport: null,
    exporting: false,
    sessionEpoch: 0,
    log: [],
    drawing: null,
    drag: null
  };

  /* Feature modules (loaded before this script via index.html). */
  var NS = window.DecoupleApp || {};
  var Canvas = NS.createCanvas({
    state: state, els: els, Core: Core, clamp: clamp,
    effectiveRegions: effectiveRegions, baseFromEffective: baseFromEffective,
    MIN_REGION_SIZE: MIN_REGION_SIZE,
    renderRegionList: renderRegionList, updateHandoffUI: updateHandoffUI,
    refreshRegionUI: refreshRegionUI, resetConfirm: resetConfirm,
    logEvent: logEvent, announce: announce
  });
  var Engine = NS.createEngine({
    state: state, Core: Core, clamp: clamp, nextTick: nextTick,
    setProgress: setProgress, toast: toast, announce: announce, logEvent: logEvent,
    applyPhaseUI: applyPhaseUI, releaseWorkPixels: releaseWorkPixels,
    effectiveRegions: effectiveRegions, isProcessAllowed: isProcessAllowed,
    updateHandoffUI: updateHandoffUI, PARAMS_VERSION: PARAMS_VERSION
  });
  var Export = NS.createExport({
    state: state, els: els, Core: Core, MIME: MIME, EXT: EXT, nextTick: nextTick,
    toast: toast, announce: announce, logEvent: logEvent, applyPhaseUI: applyPhaseUI,
    updateExportUI: updateExportUI, escapeHtml: escapeHtml, formatBytes: formatBytes, ic: ic
  });

  /* ================= helpers ================= */

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function iconSvg(name) {
    var body = ICONS[name];
    if (!body) return '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + body + '</svg>';
  }

  function ic(name) {
    var body = ICONS[name];
    if (!body) return '';
    return '<span class="ico" aria-hidden="true">' + iconSvg(name) + '</span>';
  }

  function hydrateIcons(root) {
    (root || document).querySelectorAll('[data-icon]').forEach(function (el) {
      var name = el.getAttribute('data-icon');
      var svg = iconSvg(name);
      if (svg) el.innerHTML = svg;
    });
  }

  function formatBytes(n) {
    if (!n && n !== 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  /* state.regions stores the USER's rectangles (unexpanded). The margin is a
   * view/processing parameter only: changing it must never mutate the stored
   * rectangle. Previously shrinking the slider reversed or deleted small
   * selections, producing a shifted box while the user believed it was still
   * covering the same content. */
  function effectiveRegions() {
    var m = state.margin;
    return state.regions.map(function (r) {
      return Core.expandRect(r, m, state.width, state.height);
    });
  }

  /* Inverse used only when the user resizes the visible (expanded) box. */
  function baseFromEffective(er) {
    var m = state.margin;
    var cx = er.x + er.w / 2, cy = er.y + er.h / 2;
    var w = er.w - 2 * m, h = er.h - 2 * m;
    if (w < MIN_REGION_SIZE) w = MIN_REGION_SIZE;
    if (h < MIN_REGION_SIZE) h = MIN_REGION_SIZE;
    w = Math.round(w); h = Math.round(h);
    return {
      x: clamp(Math.round(cx - w / 2), 0, Math.max(0, state.width - w)),
      y: clamp(Math.round(cy - h / 2), 0, Math.max(0, state.height - h)),
      w: w, h: h
    };
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function timeStr(d) {
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function rgbCss(c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; }

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return [26, 26, 58];
    var v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  function nextTick(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms == null ? 30 : ms); });
  }

  function toast(msg, isError) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('is-error', !!isError);
    els.toast.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('is-show'); }, 2800);
  }

  function announce(msg) {
    if (els.a11yStatus) els.a11yStatus.textContent = msg;
  }

  /* ================= log (internal events only) ================= */

  function logEvent(detail, coords) {
    state.log.push({ ts: new Date(), detail: detail, coords: coords || null });
  }

  /* ================= file info ================= */

  function renderFileInfo() {
    if (!state.filename) {
      els.fileMeta.hidden = true;
      els.importEmpty.hidden = false;
      return;
    }
    els.importEmpty.hidden = true;
    els.fileMeta.hidden = false;
    els.fileMeta.innerHTML =
      '<dt>文件</dt><dd>' + escapeHtml(state.filename) + '</dd>' +
      '<dt>大小</dt><dd>' + escapeHtml(formatBytes(state.size)) + '</dd>' +
      '<dt>尺寸</dt><dd>' + state.width + ' × ' + state.height + ' px</dd>';
  }

  /* ================= steps / phase UI ================= */

  function updateSteps() {
    var p = state.phase;
    var active = null;
    if (p === 'idle') active = 'import';
    else if (p === 'editing') active = 'select';
    else if (p === 'processing') active = 'handoff';
    else if (p === 'locked') active = 'export';
    else if (p === 'error') active = 'handoff';
    var activeIdx = active ? STEP_ORDER.indexOf(active) : 999;
    els.steps.forEach(function (li) {
      var name = li.getAttribute('data-step');
      var idx = STEP_ORDER.indexOf(name);
      li.classList.remove('is-active', 'is-done', 'is-locked');
      if (p === 'exported') {
        li.classList.add('is-done');
        li.removeAttribute('aria-current');
      } else if (name === active) {
        li.classList.add('is-active');
        li.setAttribute('aria-current', 'step');
      } else if (idx < activeIdx) {
        li.classList.add('is-done');
        li.removeAttribute('aria-current');
      } else {
        li.removeAttribute('aria-current');
      }
    });
  }

  function setBanner(text, red) {
    if (!text) { els.stageBanner.hidden = true; return; }
    els.stageBanner.hidden = false;
    els.stageBanner.textContent = text;
    els.stageBanner.classList.toggle('is-red', !!red);
  }

  function setProgress(pct, text) {
    els.progressFill.style.width = pct + '%';
    els.progressBar.setAttribute('aria-valuenow', String(pct));
    els.progressText.textContent = text;
  }

  function setRegionControls(enabled) {
    els.marginRange.disabled = !enabled;
    els.deleteRegionBtn.disabled = !enabled || state.selected < 0;
    els.clearRegionsBtn.disabled = !enabled || state.regions.length === 0;
  }

  function setParamControls(enabled) {
    var controls = els.paramsPanel.querySelectorAll('input, button');
    for (var i = 0; i < controls.length; i++) controls[i].disabled = !enabled;
  }

  function isStandaloneInterference() {
    return !!state.interference && !!state.interferenceFull && state.regions.length === 0;
  }

  function modeChipText() {
    if (isStandaloneInterference()) return '强化干扰 · 全画面';
    return MODE_LABEL[state.mode] + (state.interference ? ' + 强化干扰' : '');
  }

  function isProcessAllowed() {
    if (state.phase !== 'editing') return false;
    if (state.regions.length) return true;
    return !!state.interference && !!state.interferenceFull;
  }

  function updateModeUI() {
    var standaloneInterference = isStandaloneInterference();
    els.optHard.hidden = standaloneInterference || state.mode !== 'hard';
    els.optDecoy.hidden = standaloneInterference || state.mode !== 'decoy';
    els.optInterfere.hidden = !state.interference;
    var modeCards = document.getElementById('mode-cards');
    if (modeCards) {
      var baseCards = modeCards.querySelectorAll('.mode-card[data-mode="hard"], .mode-card[data-mode="decoy"]');
      for (var i = 0; i < baseCards.length; i++) baseCards[i].classList.toggle('is-muted', standaloneInterference);
    }
    if (state.phase === 'editing') els.stageModeChip.textContent = modeChipText();
  }

  function updateExportUI() {
    var p = state.phase;
    var canExport = (p === 'locked' || p === 'exported') && !state.exporting;
    var fmt = state.format.toUpperCase();
    els.exportBtn.disabled = !canExport;
    if (state.exporting) els.exportBtn.textContent = '正在保存…';
    else if (p === 'locked') els.exportBtn.textContent = '保存 ' + fmt;
    else if (p === 'exported') els.exportBtn.textContent = '再次保存 ' + fmt;
    else els.exportBtn.textContent = '先开始打码';
    els.formatSelect.disabled = state.exporting;
    els.qualityRange.disabled = state.exporting;
    els.qualityField.hidden = state.format === 'png';
  }

  function updateHandoffUI() {
    var p = state.phase;
    var st = els.handoffState;
    st.classList.remove('is-locked');
    els.processBtn.classList.remove('is-confirm');
    if (p === 'editing') {
      var standalone = isStandaloneInterference();
      els.stageTitle.textContent = standalone ? '02 · 全画面强化干扰' : '02 · 框选打码区域';
      els.stageHint.textContent = standalone
        ? '全画面强化干扰：无需框选，直接开始打码。'
        : '按住拖动框出要打码的区域；可移动、缩放或删除。';
      if (!isProcessAllowed()) {
        els.processBtn.disabled = true;
        els.processBtn.textContent = '开始打码';
        st.textContent = (state.interference && !state.interferenceFull)
          ? '请框选区域，或将范围改为全画面。'
          : '先框选至少一个区域。';
      } else if (state.confirmPending) {
        els.processBtn.disabled = false;
        els.processBtn.textContent = '再次点击 · 确认打码';
        els.processBtn.classList.add('is-confirm');
        st.textContent = '确认后不可撤销。';
      } else {
        els.processBtn.disabled = false;
        els.processBtn.textContent = '开始打码';
        st.textContent = state.regions.length
          ? state.regions.length + ' 个区域 · ' + modeChipText()
          : '全画面强化干扰 · 无需框选';
      }
    } else if (p === 'processing') {
      els.processBtn.disabled = true;
      els.processBtn.textContent = '正在打码…';
      st.textContent = '正在处理…';
    } else if (p === 'locked' || p === 'exported') {
      els.processBtn.disabled = true;
      els.processBtn.textContent = '已打码';
      st.classList.add('is-locked');
      st.textContent = '打码完成，可以保存图片。';
    } else if (p === 'error') {
      els.processBtn.disabled = true;
      els.processBtn.textContent = '处理失败';
      st.textContent = '请重新开始。';
    } else {
      els.processBtn.disabled = true;
      els.processBtn.textContent = '开始打码';
      st.textContent = '选图并框出要打码的区域。';
    }
  }

  function applyPhaseUI() {
    var p = state.phase;
    var hasImage = p !== 'idle';
    var editing = p === 'editing';
    var paramEnabled = editing || p === 'idle';

    els.dropzone.hidden = hasImage;
    els.stageBody.hidden = !hasImage;
    els.workbench.classList.toggle('app-locked', !editing);
    els.editToolGroup.hidden = !editing;
    els.resetBtn.textContent = p === 'processing' ? '取消处理' : '重新开始';
    els.stageTitle.textContent =
      p === 'idle' ? '01 · 选择图片' :
      p === 'editing' ? (isStandaloneInterference() ? '02 · 全画面强化干扰' : '02 · 框选打码区域') :
      p === 'processing' ? '03 · 正在打码' :
      p === 'locked' ? '04 · 预览' :
      p === 'exported' ? '05 · 已保存' :
      '处理失败';

    if (hasImage) {
      els.fileChip.textContent = state.filename + ' · ' + formatBytes(state.size);
      els.dimsChip.textContent = state.width + ' × ' + state.height + ' px';
    } else {
      els.fileChip.textContent = '未选择图片';
      els.dimsChip.textContent = '— × — px';
    }

    setRegionControls(editing);
    setParamControls(paramEnabled);
    renderRegionList();
    updateHandoffUI();
    updateExportUI();
    updateSteps();

    if (p === 'idle') {
      setBanner('', false);
      els.stageModeChip.textContent = '等待选择';
      els.stageHint.textContent = '选择一张图片开始。';
      setProgress(0, '待选择');
      els.exportResult.hidden = true;
      els.exportResult.innerHTML = '';
    } else if (p === 'editing') {
      setBanner('', false);
      els.stageModeChip.textContent = modeChipText();
      els.stageHint.textContent = isStandaloneInterference()
        ? '全画面强化干扰：无需框选，直接开始打码。'
        : '按住拖动框出要打码的区域；可移动、缩放或删除。';
      setProgress(30, '框选中');
    } else if (p === 'processing') {
      setBanner('正在打码…', false);
      els.stageModeChip.textContent = '处理中';
      els.stageHint.textContent = '正在处理…';
      /* Keep the in-flight progress below every handoff/worker stage (52..90)
       * so the bar never moves backwards once processing actually starts. */
      setProgress(50, '处理中…');
    } else if (p === 'locked') {
      setBanner('打码完成', false);
      els.stageModeChip.textContent = '已打码';
      els.stageHint.textContent = '预览打码后的图片。';
      setProgress(90, '待保存');
    } else if (p === 'exported') {
      setBanner('已保存', false);
      els.stageModeChip.textContent = '已保存';
      els.stageHint.textContent = '可切换格式再次保存。';
      setProgress(100, '已保存');
    } else if (p === 'error') {
      setBanner('处理失败，请重新开始', true);
      els.stageModeChip.textContent = '处理失败';
      els.stageHint.textContent = '请点击「重新开始」。';
      setProgress(0, '失败');
    }

    if (hasImage) {
      els.canvas.width = state.width;
      els.canvas.height = state.height;
      Canvas.redraw();
    } else {
      els.canvas.width = 0;
      els.canvas.height = 0;
    }
    announce((hasImage ? state.filename + '，' : '') + '当前阶段：' + els.stageModeChip.textContent);
  }

  /* ================= regions UI ================= */

  function resetConfirm() {
    if (state.confirmPending) {
      state.confirmPending = false;
      if (state.phase === 'editing') updateHandoffUI();
    }
  }

  function renderRegionList() {
    var regions = effectiveRegions();
    if (!regions.length) {
      els.regionEmpty.hidden = false;
      els.regionList.innerHTML = '';
      els.regionSummary.textContent = '';
    } else {
      els.regionEmpty.hidden = true;
      var html = '';
      for (var i = 0; i < regions.length; i++) {
        var r = regions[i];
        html += '<li class="region-item' + (i === state.selected ? ' is-selected' : '') + '" data-index="' + i + '">' +
          '<span class="r-idx">' + pad2(i + 1) + '</span>' +
          '<span class="r-bounds">x' + r.x + ' y' + r.y + ' · ' + r.w + '×' + r.h + '</span>' +
          '<button type="button" class="r-del" data-index="' + i + '" title="删除区域 #' + (i + 1) + '" aria-label="删除区域 #' + (i + 1) + '">' + ic('close-line') + '</button>' +
          '</li>';
      }
      els.regionList.innerHTML = html;
      els.regionSummary.textContent = '共 ' + regions.length + ' 个区域 · 已含外扩 ' + state.margin + ' px';
    }
    if (state.phase === 'editing') {
      els.deleteRegionBtn.disabled = state.selected < 0;
      els.clearRegionsBtn.disabled = regions.length === 0;
    }
  }

  function refreshRegionUI() {
    renderRegionList();
    updateModeUI();
    updateHandoffUI();
  }

  function selectRegion(i) {
    if (state.phase !== 'editing') return;
    state.selected = i;
    renderRegionList();
    Canvas.redraw();
  }

  function removeRegion(i) {
    if (state.phase !== 'editing') return;
    if (i < 0 || i >= state.regions.length) return;
    state.regions.splice(i, 1);
    if (state.selected === i) state.selected = -1;
    else if (state.selected > i) state.selected -= 1;
    resetConfirm();
    refreshRegionUI();
    Canvas.redraw();
    announce('已删除区域，剩余 ' + state.regions.length + ' 个');
  }

  function clearRegions() {
    if (state.phase !== 'editing' || !state.regions.length) return;
    state.regions = [];
    state.selected = -1;
    state.drawing = null;
    state.drag = null;
    resetConfirm();
    refreshRegionUI();
    Canvas.redraw();
  }

  /* ================= params ================= */

  function updateAlphaLabel() {
    els.alphaOut.textContent = state.alpha + '%';
  }

  function updateColorUI() {
    var hex = '#' + state.color.map(function (v) { return pad2(v.toString(16)); }).join('');
    els.hardColor.value = hex;
    els.hardColorOut.textContent = hex;
    var sw = els.hardSwatches.querySelectorAll('.swatch');
    for (var i = 0; i < sw.length; i++) {
      sw[i].classList.toggle('is-active', sw[i].getAttribute('data-color').toLowerCase() === hex.toLowerCase());
    }
  }

  function syncParamLabels() {
    els.marginOut.textContent = state.margin + ' px';
    els.blockSizeOut.textContent = state.blockSize + ' px';
    els.scaleOut.textContent = String(state.scale);
    els.blurOut.textContent = state.blur + ' px';
    els.qualityOut.textContent = String(state.quality);
    updateAlphaLabel();
    updateColorUI();
    els.marginRange.value = String(state.margin);
    els.blockSize.value = String(state.blockSize);
    els.alphaRange.value = String(state.alpha);
    els.scaleRange.value = String(state.scale);
    els.blurRange.value = String(state.blur);
    els.qualityRange.value = String(state.quality);
    els.hardFillSeg.querySelectorAll('.seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-fill') === state.fill); });
    els.decoyTypeSeg.querySelectorAll('.seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === state.decoyType); });
    els.hardColorField.hidden = state.fill !== 'solid';
    var radios = document.querySelectorAll('#panel-params input[name="mode"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === state.mode;
    els.interfereToggle.checked = !!state.interference;
    var scopeBtns = els.interfereScopeSeg.querySelectorAll('.seg-btn');
    for (var s = 0; s < scopeBtns.length; s++) {
      scopeBtns[s].classList.toggle('active', scopeBtns[s].getAttribute('data-scope') === (state.interferenceFull ? 'full' : 'regions'));
    }
  }

  function resetParamDefaults() {
    state.margin = 2; state.mode = 'hard'; state.interference = false; state.interferenceFull = false;
    state.fill = 'solid'; state.color = [26, 26, 58];
    state.blockSize = 12; state.decoyType = 'blocks'; state.alpha = 8; state.scale = 4; state.blur = 1;
    state.format = 'png'; state.quality = 92;
    els.formatSelect.value = 'png';
    syncParamLabels();
    updateModeUI();
  }

  /* ================= import / reset ================= */

  function releaseWorkPixels() {
    if (state.workPixels) {
      Canvas.clearBaseCache();
      try { state.workPixels.fill(0); } catch (e) { /* ignore */ }
      state.workPixels = null;
    }
  }

  function releaseCanvasPixels() {
    if (state.canvasPixels) {
      Canvas.clearBaseCache();
      try { state.canvasPixels.fill(0); } catch (e) { /* ignore */ }
      state.canvasPixels = null;
    }
  }

  function decodeFile(file) {
    return new Promise(function (resolve, reject) {
      var tmp = document.createElement('canvas');
      function finish(drawable, w, h, cleanup) {
        if (!w || !h) { reject(new Error('无法读取图片尺寸')); return; }
        if (w * h > MAX_IMAGE_PIXELS) {
          if (cleanup) cleanup();
          reject(new Error('图片超过 ' + (MAX_IMAGE_PIXELS / 1e6) + ' MP 上限，请缩小后重试'));
          return;
        }
        try {
          tmp.width = w; tmp.height = h;
          var ctx = tmp.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(drawable, 0, 0, w, h);
          var data = ctx.getImageData(0, 0, w, h).data;
          tmp.width = 0; tmp.height = 0;
          if (cleanup) cleanup();
          resolve({ width: w, height: h, pixels: data });
        } catch (err) {
          tmp.width = 0; tmp.height = 0;
          if (cleanup) cleanup();
          reject(new Error('图片解码失败：尺寸过大或格式不受支持'));
        }
      }
      if (typeof createImageBitmap === 'function') {
        createImageBitmap(file).then(function (bmp) {
          finish(bmp, bmp.width, bmp.height, function () { if (bmp.close) bmp.close(); });
        }).catch(function () { decodeWithImg(); });
      } else {
        decodeWithImg();
      }
      function decodeWithImg() {
        var url = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () {
          finish(img, img.naturalWidth, img.naturalHeight, function () {
            URL.revokeObjectURL(url);
            try { img.src = ''; } catch (e) { /* ignore */ }
          });
        };
        img.onerror = function () {
          URL.revokeObjectURL(url);
          reject(new Error('无法解码该图片：格式不受支持或文件已损坏'));
        };
        img.src = url;
      }
    });
  }

  function isSupportedImage(file) {
    var type = String(file.type || '').toLowerCase();
    if (type) return Object.prototype.hasOwnProperty.call(SUPPORTED_MIME, type);
    return /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '');
  }

  async function handleFile(file) {
    if (!file) return;
    if (state.phase === 'processing' || state.exporting) {
      toast('正在处理，请稍候');
      return;
    }
    if (state.phase === 'editing') {
      toast('请先点击「重新开始」再导入新图片');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast('图片超过 ' + formatBytes(MAX_IMAGE_BYTES) + ' 上限，请压缩后重试', true);
      return;
    }
    if (!isSupportedImage(file)) {
      toast('请选择 PNG / JPEG / WebP / GIF / BMP / AVIF 图片', true);
      return;
    }
    var epoch = state.sessionEpoch;
    try {
      var buf = await file.arrayBuffer();
      var meta = Core.scanMetadata(new Uint8Array(buf));
      var decoded = await decodeFile(file);
      if (epoch !== state.sessionEpoch) return;
      /* success: install new session and drop any previous buffers */
      resetSession();
      state.phase = 'editing';
      state.filename = file.name || 'image';
      state.size = file.size;
      state.width = decoded.width;
      state.height = decoded.height;
      state.meta = meta;
      state.workPixels = decoded.pixels;
      state.formatLabel = meta.format;
      renderFileInfo();
      syncParamLabels();
      updateModeUI();
      applyPhaseUI();
      logEvent('导入图片 · ' + meta.format + ' · ' + state.width + '×' + state.height + ' · ' + formatBytes(state.size));
      toast('图片已导入');
      announce('图片已导入，请在画布上框选要打码的区域。');
      try { els.fileInput.value = ''; } catch (e) { /* ignore */ }
    } catch (err) {
      if (epoch !== state.sessionEpoch) return;
      toast('导入失败：' + (err && err.message ? err.message : '未知错误'), true);
      try { els.fileInput.value = ''; } catch (e2) { /* ignore */ }
    }
  }

  var sampleLoadPromise = null;

  function ensureSampleLoaded() {
    if (window.DECOUPLE_SAMPLE && typeof window.DECOUPLE_SAMPLE.base64 === 'string') return Promise.resolve();
    if (sampleLoadPromise) return sampleLoadPromise;
    sampleLoadPromise = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'assets/sample-doc.js';
      script.async = true;
      script.onload = function () {
        if (window.DECOUPLE_SAMPLE && typeof window.DECOUPLE_SAMPLE.base64 === 'string') resolve();
        else reject(new Error('sample asset incomplete'));
      };
      script.onerror = function () { reject(new Error('sample script failed')); };
      document.head.appendChild(script);
    });
    sampleLoadPromise.catch(function () { sampleLoadPromise = null; });
    return sampleLoadPromise;
  }

  async function loadSampleImage() {
    if (els.sampleBtn) els.sampleBtn.disabled = true;
    try {
      await ensureSampleLoaded();
      var sample = window.DECOUPLE_SAMPLE;
      if (!sample || typeof sample.base64 !== 'string') {
        toast('示例图片不可用', true);
        return;
      }
      var bin = atob(sample.base64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var file;
      try {
        file = new File([bytes], sample.filename || 'doc.png', { type: sample.mime || 'image/png' });
      } catch (e) {
        file = new Blob([bytes], { type: sample.mime || 'image/png' });
        try { Object.defineProperty(file, 'name', { value: sample.filename || 'doc.png' }); } catch (e2) { /* ignore */ }
      }
      await handleFile(file);
    } catch (err) {
      toast('示例图片加载失败', true);
    } finally {
      if (els.sampleBtn) els.sampleBtn.disabled = false;
    }
  }

  function resetSession() {
    state.sessionEpoch += 1;
    Engine.reset();
    Canvas.clearBaseCache();
    releaseWorkPixels();
    releaseCanvasPixels();
    if (uploadObjUrl) { URL.revokeObjectURL(uploadObjUrl); uploadObjUrl = null; }
    state.phase = 'idle';
    state.filename = ''; state.size = 0; state.formatLabel = ''; state.width = 0; state.height = 0;
    state.meta = null;
    state.regions = []; state.selected = -1;
    state.confirmPending = false; state.audit = null; state.processResult = null; state.lastRun = null; state.lastExport = null;
    state.exporting = false; state.drawing = null; state.drag = null;
    state.log = [];
    resetParamDefaults();
    renderFileInfo();
    renderRegionList();
    els.exportResult.hidden = true;
    els.exportResult.innerHTML = '';
    els.exportResult.classList.remove('is-ok');
    applyPhaseUI();
  }

  /* ================= events ================= */

  function bindEvents() {
    els.dropzone.addEventListener('click', function () { els.fileInput.click(); });
    els.dropzone.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); els.fileInput.click(); }
    });
    els.sampleBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      loadSampleImage();
    });
    els.sampleBtn.addEventListener('keydown', function (ev) { ev.stopPropagation(); });
    els.fileInput.addEventListener('change', function () {
      var f = els.fileInput.files && els.fileInput.files[0];
      if (f) handleFile(f);
    });
    els.changeFileBtn.addEventListener('click', function () { els.fileInput.click(); });

    /* drag & drop anywhere on the page */
    var dragDepth = 0;
    window.addEventListener('dragenter', function (ev) {
      ev.preventDefault();
      dragDepth++;
      if (!els.dropzone.hidden) els.dropzone.classList.add('is-drag');
    });
    window.addEventListener('dragover', function (ev) { ev.preventDefault(); });
    window.addEventListener('dragleave', function (ev) {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) els.dropzone.classList.remove('is-drag');
    });
    window.addEventListener('drop', function (ev) {
      ev.preventDefault();
      dragDepth = 0;
      els.dropzone.classList.remove('is-drag');
      var files = ev.dataTransfer && ev.dataTransfer.files;
      if (files && files.length) handleFile(files[0]);
    });

    /* paste image only when safe (no editing session in progress) */
    window.addEventListener('paste', function (ev) {
      var items = ev.clipboardData && ev.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          if (state.phase === 'editing' || state.phase === 'processing') {
            toast('请先点击「重新开始」再粘贴新图片');
            return;
          }
          var f = items[i].getAsFile();
          if (f) { ev.preventDefault(); handleFile(f); }
          return;
        }
      }
    });

    els.resetBtn.addEventListener('click', function () {
      if (state.phase === 'processing') {
        if (Engine.cancelProcessing()) return;
        toast('正在处理，请稍候');
        return;
      }
      if (state.exporting) { toast('正在保存，请稍候'); return; }
      resetSession();
      toast('已重置');
      announce('已重置');
    });

    els.processBtn.addEventListener('click', Engine.processHandoff);
    els.exportBtn.addEventListener('click', Export.exportImage);

    els.marginRange.addEventListener('input', function () {
      if (state.phase !== 'editing') return;
      var next = parseInt(els.marginRange.value, 10);
      if (!isFinite(next) || next === state.margin) return;
      state.margin = next;
      els.marginOut.textContent = next + ' px';
      /* Only the view parameter changes. state.regions keeps the user's
       * original rectangles, so repeated slider moves can never flip, shift
       * or delete a selection. */
      resetConfirm();
      refreshRegionUI();
      Canvas.redraw();
    });

    els.regionList.addEventListener('click', function (ev) {
      var del = ev.target.closest ? ev.target.closest('.r-del') : null;
      if (del) {
        removeRegion(parseInt(del.getAttribute('data-index'), 10));
        return;
      }
      var item = ev.target.closest ? ev.target.closest('.region-item') : null;
      if (item) selectRegion(parseInt(item.getAttribute('data-index'), 10));
    });
    els.deleteRegionBtn.addEventListener('click', function () {
      if (state.selected >= 0) removeRegion(state.selected);
    });
    els.clearRegionsBtn.addEventListener('click', clearRegions);

    /* mode radios */
    var radios = document.querySelectorAll('#panel-params input[name="mode"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].addEventListener('change', function () {
        if (!this.checked) return;
        state.mode = this.value;
        resetConfirm();
        updateModeUI();
        updateHandoffUI();
      });
    }

    els.interfereToggle.addEventListener('change', function () {
      state.interference = !!this.checked;
      if (state.interference && !state.regions.length) state.interferenceFull = true;
      resetConfirm();
      syncParamLabels();
      updateModeUI();
      updateHandoffUI();
    });
    els.interfereScopeSeg.addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('.seg-btn') : null;
      if (!btn || els.interfereScopeSeg.querySelector('.seg-btn').disabled) return;
      state.interferenceFull = btn.getAttribute('data-scope') === 'full';
      syncParamLabels();
      resetConfirm();
      updateModeUI();
      updateHandoffUI();
    });

    /* hard options */
    els.hardFillSeg.addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('.seg-btn') : null;
      if (!btn || els.hardFillSeg.querySelector('.seg-btn').disabled) return;
      state.fill = btn.getAttribute('data-fill');
      syncParamLabels();
      resetConfirm();
    });
    els.hardColor.addEventListener('input', function () {
      state.color = hexToRgb(this.value);
      updateColorUI();
      resetConfirm();
    });
    els.hardSwatches.addEventListener('click', function (ev) {
      var sw = ev.target.closest ? ev.target.closest('.swatch') : null;
      if (!sw || sw.disabled) return;
      state.color = hexToRgb(sw.getAttribute('data-color'));
      updateColorUI();
      resetConfirm();
    });

    /* decoy / interference options */
    els.decoyTypeSeg.addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('.seg-btn') : null;
      if (!btn || els.decoyTypeSeg.querySelector('.seg-btn').disabled) return;
      state.decoyType = btn.getAttribute('data-type');
      syncParamLabels();
      resetConfirm();
    });
    els.blockSize.addEventListener('input', function () {
      state.blockSize = parseInt(this.value, 10);
      els.blockSizeOut.textContent = state.blockSize + ' px';
      resetConfirm();
    });
    els.alphaRange.addEventListener('input', function () {
      state.alpha = parseInt(this.value, 10);
      updateAlphaLabel();
      resetConfirm();
    });
    els.scaleRange.addEventListener('input', function () {
      state.scale = parseInt(this.value, 10);
      els.scaleOut.textContent = String(state.scale);
      resetConfirm();
    });
    els.blurRange.addEventListener('input', function () {
      state.blur = parseInt(this.value, 10);
      els.blurOut.textContent = state.blur + ' px';
      resetConfirm();
    });

    /* export options */
    els.formatSelect.addEventListener('change', function () {
      state.format = this.value;
      updateExportUI();
    });
    els.qualityRange.addEventListener('input', function () {
      state.quality = parseInt(this.value, 10);
      els.qualityOut.textContent = String(state.quality);
    });

    /* canvas pointer interactions */
    Canvas.attach(els.canvas);

    /* keyboard */
    window.addEventListener('keydown', function (ev) {
      var t = ev.target;
      var tag = t && t.tagName ? t.tagName.toUpperCase() : '';
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable);
      if (ev.key === 'Escape') {
        if (state.phase === 'editing') {
          if (state.drawing || state.drag) { state.drawing = null; state.drag = null; Canvas.redraw(); }
          else { state.selected = -1; state.confirmPending = false; renderRegionList(); Canvas.redraw(); updateHandoffUI(); }
        }
        return;
      }
      if (typing) return;
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && state.phase === 'editing' && state.selected >= 0) {
        ev.preventDefault();
        removeRegion(state.selected);
      }
    });
  }

  /* ================= init ================= */

  function init() {
    var ids = [
      'dropzone', 'file-input', 'stage-body', 'file-chip', 'dims-chip', 'preview-canvas', 'canvas-wrap',
      'delete-region-btn', 'clear-regions-btn', 'reset-btn', 'stage-mode-chip', 'stage-banner', 'stage-hint',
      'progress-bar', 'progress-fill', 'progress-text', 'import-empty', 'file-meta',
      'change-file-btn', 'sample-btn', 'margin-range', 'margin-out', 'region-empty',
      'region-list', 'region-summary', 'opt-hard', 'opt-decoy', 'opt-interfere', 'hard-fill-seg', 'hard-color-field',
      'hard-color', 'hard-color-out', 'hard-swatches', 'block-size', 'block-size-out', 'decoy-type-seg',
      'alpha-range', 'alpha-out', 'scale-range', 'scale-out', 'blur-range', 'blur-out',
      'interfere-toggle', 'interfere-scope-seg',
      'process-btn', 'handoff-state', 'format-select', 'quality-field', 'quality-range', 'quality-out', 'export-btn',
      'export-result', 'toast', 'a11y-status',
      'stage-title', 'edit-tool-group'
    ];
    ids.forEach(function (id) { els[toCamel(id)] = $(id); });
    els.canvas = els.previewCanvas;
    els.steps = Array.prototype.slice.call(document.querySelectorAll('#steps-rail .step'));
    els.workbench = $('workbench');
    els.paramsPanel = $('panel-params');
    els.regionsPanel = $('panel-regions');

    hydrateIcons(document);
    bindEvents();
    resetParamDefaults();
    applyPhaseUI();
    window.DECOUPLE_READY = true;
  }

  function toCamel(id) {
    return id.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /* expose a read-only diagnostic handle for E2E verification */
  window.__DECOUPLE__ = {
    state: state,
    version: PARAMS_VERSION,
    getSnapshot: function () {
      return {
        phase: state.phase,
        width: state.width,
        height: state.height,
        /* Keep the established E2E contract: reported rectangles are the
         * effective (expanded) ones, while state.regions holds user originals. */
        regions: effectiveRegions().map(function (r) { return { x: r.x, y: r.y, w: r.w, h: r.h }; }),
        mode: state.mode,
        interference: {
          enabled: !!state.interference,
          fullFrame: !!state.interferenceFull,
          alpha: state.alpha,
          scale: state.scale,
          blur: state.blur
        },
        confirmPending: state.confirmPending,
        workPixelsHeld: state.workPixels !== null,
        canvasPixelsHeld: state.canvasPixels !== null,
        audit: state.audit ? Object.assign({}, state.audit) : null,
        logCount: state.log.length,
        exported: state.lastExport ? { format: state.lastExport.format, bytes: state.lastExport.bytes } : null,
        lastRun: state.lastRun ? Object.assign({}, state.lastRun) : null,
        redraw: Canvas.stats(),
        workerSource: typeof window.DECOUPLE_WORKER_SOURCE === 'string' && window.DECOUPLE_WORKER_SOURCE.length > 0
      };
    }
  };
})();
