/* DECOUPLE — app.js
 * Local-only image de-identification workbench.
 * Data contract:
 *  - The single working copy (state.workPixels) is the only full-image buffer during editing.
 *  - One-way handoff copies ONLY outside-region segments into a new zero-filled canvas,
 *    then overwrites (zero-fills) and releases the working copy before decoy generation.
 *  - Decoy/pixelate/interference/fill operate ONLY on the replacement canvas.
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
    lastExport: null,
    exporting: false,
    sessionEpoch: 0,
    log: [],
    drawing: null,
    drag: null
  };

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
    var locked = p === 'locked' || p === 'exported';
    var paramEnabled = editing || p === 'idle';

    els.dropzone.hidden = hasImage;
    els.stageBody.hidden = !hasImage;
    els.workbench.classList.toggle('app-locked', !editing);
    els.editToolGroup.hidden = !editing;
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
      setProgress(65, '处理中…');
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
      redraw();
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
    var regions = state.regions;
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
    redraw();
  }

  function removeRegion(i) {
    if (state.phase !== 'editing') return;
    if (i < 0 || i >= state.regions.length) return;
    state.regions.splice(i, 1);
    if (state.selected === i) state.selected = -1;
    else if (state.selected > i) state.selected -= 1;
    resetConfirm();
    refreshRegionUI();
    redraw();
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
    redraw();
  }

  /* ================= canvas preview ================= */

  function handleSize() {
    return Math.max(7, Math.round(Math.min(state.width, state.height) * 0.018));
  }

  function handlePoints(r) {
    var cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    return {
      nw: [r.x, r.y], n: [cx, r.y], ne: [r.x + r.w, r.y],
      e: [r.x + r.w, cy], se: [r.x + r.w, r.y + r.h], s: [cx, r.y + r.h],
      sw: [r.x, r.y + r.h], w: [r.x, cy]
    };
  }

  function hitHandle(px, py, r, thX, thY) {
    if (!r) return null;
    var pts = handlePoints(r);
    var names = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    for (var i = 0; i < names.length; i++) {
      var p = pts[names[i]];
      if (Math.abs(px - p[0]) <= thX && Math.abs(py - p[1]) <= thY) return names[i];
    }
    return null;
  }

  function cursorForHandle(h) {
    if (h === 'nw' || h === 'se') return 'nwse-resize';
    if (h === 'ne' || h === 'sw') return 'nesw-resize';
    if (h === 'n' || h === 's') return 'ns-resize';
    if (h === 'e' || h === 'w') return 'ew-resize';
    return 'crosshair';
  }

  function redraw() {
    var W = state.width, H = state.height;
    if (!W || !H) return;
    var p = state.phase;
    var src = null;
    if (p === 'editing' || p === 'processing') src = state.workPixels;
    else if (p === 'locked' || p === 'exported' || p === 'error') src = state.canvasPixels;
    if (!src || src.length !== W * H * 4) return;
    if (els.canvas.width !== W) els.canvas.width = W;
    if (els.canvas.height !== H) els.canvas.height = H;
    var ctx = els.canvas.getContext('2d');
    ctx.putImageData(new ImageData(src, W, H), 0, 0);

    if (!state.regions.length && !state.drawing) return;
    var lw = Math.max(2, Math.round(Math.min(W, H) / 320) + 1);
    var hs = handleSize();

    /* subtle veil to distinguish editing overlay from final pixels */
    if (state.phase === 'editing' || state.phase === 'processing') {
      ctx.save();
      ctx.fillStyle = 'rgba(26,26,58,0.10)';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    for (var i = 0; i < state.regions.length; i++) {
      var r = state.regions[i];
      var sel = i === state.selected && state.phase === 'editing';
      ctx.save();
      ctx.fillStyle = sel ? 'rgba(255,58,56,0.30)' : 'rgba(255,58,56,0.16)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.lineWidth = sel ? lw + 1 : lw;
      ctx.strokeStyle = sel ? '#1a1a3a' : '#ff3a38';
      if (state.phase !== 'editing') ctx.setLineDash([Math.max(4, lw * 2.5), Math.max(3, lw * 1.8)]);
      ctx.strokeRect(r.x + ctx.lineWidth / 2, r.y + ctx.lineWidth / 2, Math.max(0, r.w - ctx.lineWidth), Math.max(0, r.h - ctx.lineWidth));
      ctx.restore();
    }

    if (state.phase === 'editing' && state.selected >= 0 && state.regions[state.selected]) {
      var sr = state.regions[state.selected];
      var pts = handlePoints(sr);
      var names = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
      for (var k = 0; k < names.length; k++) {
        var hp = pts[names[k]];
        ctx.save();
        ctx.fillStyle = '#f4ead3';
        ctx.strokeStyle = '#1a1a3a';
        ctx.lineWidth = Math.max(1.5, lw * 0.75);
        ctx.fillRect(hp[0] - hs / 2, hp[1] - hs / 2, hs, hs);
        ctx.strokeRect(hp[0] - hs / 2, hp[1] - hs / 2, hs, hs);
        ctx.restore();
      }
    }

    if (state.drawing) {
      var d = state.drawing;
      var x0 = Math.min(d.x0, d.x1), y0 = Math.min(d.y0, d.y1);
      var dw = Math.abs(d.x1 - d.x0), dh = Math.abs(d.y1 - d.y0);
      ctx.save();
      ctx.fillStyle = 'rgba(26,26,58,0.16)';
      ctx.fillRect(x0, y0, dw, dh);
      ctx.strokeStyle = '#1a1a3a';
      ctx.lineWidth = lw;
      ctx.setLineDash([Math.max(5, lw * 2.5), Math.max(4, lw * 2)]);
      ctx.strokeRect(x0 + lw / 2, y0 + lw / 2, Math.max(0, dw - lw), Math.max(0, dh - lw));
      ctx.restore();
    }
  }

  function canvasPoint(ev) {
    var rect = els.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var scaleX = state.width / rect.width;
    var scaleY = state.height / rect.height;
    return {
      x: clamp((ev.clientX - rect.left) * scaleX, 0, state.width),
      y: clamp((ev.clientY - rect.top) * scaleY, 0, state.height),
      scaleX: scaleX,
      scaleY: scaleY
    };
  }

  function regionAt(px, py) {
    for (var i = state.regions.length - 1; i >= 0; i--) {
      var r = state.regions[i];
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return i;
    }
    return -1;
  }

  function onPointerDown(ev) {
    if (state.phase !== 'editing') return;
    if (ev.button != null && ev.button !== 0) return;
    var cp = canvasPoint(ev);
    if (!cp) return;
    ev.preventDefault();
    try { els.canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    var thX = 10 * cp.scaleX, thY = 10 * cp.scaleY;
    if (state.selected >= 0) {
      var h = hitHandle(cp.x, cp.y, state.regions[state.selected], thX, thY);
      if (h) {
        state.drag = { type: 'resize', handle: h, index: state.selected, orig: Object.assign({}, state.regions[state.selected]) };
        els.canvas.style.cursor = cursorForHandle(h);
        resetConfirm();
        return;
      }
    }
    var hit = regionAt(cp.x, cp.y);
    if (hit >= 0) {
      if (state.selected !== hit) {
        state.selected = hit;
        renderRegionList();
        redraw();
      }
      state.drag = { type: 'move', index: hit, startX: cp.x, startY: cp.y, orig: Object.assign({}, state.regions[hit]) };
      els.canvas.style.cursor = 'move';
      resetConfirm();
      return;
    }
    state.selected = -1;
    var sx = Math.floor(cp.x), sy = Math.floor(cp.y);
    state.drawing = { x0: sx, y0: sy, x1: sx, y1: sy };
    renderRegionList();
    redraw();
  }

  function onPointerMove(ev) {
    if (state.phase !== 'editing') return;
    var cp = canvasPoint(ev);
    if (!cp) return;
    if (state.drawing) {
      state.drawing.x1 = Math.min(state.width, Math.floor(cp.x));
      state.drawing.y1 = Math.min(state.height, Math.floor(cp.y));
      redraw();
      return;
    }
    if (state.drag) {
      var drag = state.drag;
      if (drag.type === 'move') {
        var dx = Math.round(cp.x - drag.startX), dy = Math.round(cp.y - drag.startY);
        var nx = clamp(drag.orig.x + dx, 0, state.width - drag.orig.w);
        var ny = clamp(drag.orig.y + dy, 0, state.height - drag.orig.h);
        state.regions[drag.index] = { x: nx, y: ny, w: drag.orig.w, h: drag.orig.h };
      } else {
        var o = drag.orig, MIN = 4;
        var x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
        var hd = drag.handle;
        if (hd.indexOf('w') >= 0) x0 = clamp(Math.round(cp.x), 0, x1 - MIN);
        if (hd.indexOf('e') >= 0) x1 = clamp(Math.round(cp.x), x0 + MIN, state.width);
        if (hd.indexOf('n') >= 0) y0 = clamp(Math.round(cp.y), 0, y1 - MIN);
        if (hd.indexOf('s') >= 0) y1 = clamp(Math.round(cp.y), y0 + MIN, state.height);
        state.regions[drag.index] = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      redraw();
      return;
    }
    /* hover cursor */
    var thX = 10 * cp.scaleX, thY = 10 * cp.scaleY;
    var cur = 'crosshair';
    if (state.selected >= 0) {
      var hh = hitHandle(cp.x, cp.y, state.regions[state.selected], thX, thY);
      if (hh) cur = cursorForHandle(hh);
      else if (regionAt(cp.x, cp.y) >= 0) cur = 'move';
    } else if (regionAt(cp.x, cp.y) >= 0) cur = 'pointer';
    els.canvas.style.cursor = cur;
  }

  function onPointerUp(ev) {
    if (state.phase !== 'editing') return;
    try { els.canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    if (state.drawing) {
      var d = state.drawing;
      state.drawing = null;
      var rx = Math.min(d.x0, d.x1), ry = Math.min(d.y0, d.y1);
      var rw = Math.abs(d.x1 - d.x0), rh = Math.abs(d.y1 - d.y0);
      if (rw >= 4 && rh >= 4) {
        var expanded = Core.expandRect({ x: rx, y: ry, w: rw, h: rh }, state.margin, state.width, state.height);
        if (Core.isValidRect(expanded)) {
          state.regions.push(expanded);
          state.selected = state.regions.length - 1;
          resetConfirm();
          refreshRegionUI();
          logEvent('新增框选 #' + state.regions.length + ' · 模式=' + state.mode + ' · 外扩=' + state.margin + 'px', [expanded]);
          announce('已新增框选区域 ' + state.regions.length);
        }
      }
      renderRegionList();
      redraw();
      updateHandoffUI();
      return;
    }
    if (state.drag) {
      state.drag = null;
      resetConfirm();
      refreshRegionUI();
      redraw();
    }
  }

  function onPointerCancel(ev) {
    if (state.drawing) { state.drawing = null; redraw(); }
    if (state.drag) { state.drag = null; refreshRegionUI(); redraw(); }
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
      try { state.workPixels.fill(0); } catch (e) { /* ignore */ }
      state.workPixels = null;
    }
  }

  function releaseCanvasPixels() {
    if (state.canvasPixels) {
      try { state.canvasPixels.fill(0); } catch (e) { /* ignore */ }
      state.canvasPixels = null;
    }
  }

  function decodeFile(file) {
    return new Promise(function (resolve, reject) {
      var tmp = document.createElement('canvas');
      function finish(drawable, w, h, cleanup) {
        if (!w || !h) { reject(new Error('无法读取图片尺寸')); return; }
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
    releaseWorkPixels();
    releaseCanvasPixels();
    if (uploadObjUrl) { URL.revokeObjectURL(uploadObjUrl); uploadObjUrl = null; }
    state.phase = 'idle';
    state.filename = ''; state.size = 0; state.formatLabel = ''; state.width = 0; state.height = 0;
    state.meta = null;
    state.regions = []; state.selected = -1;
    state.confirmPending = false; state.audit = null; state.processResult = null; state.lastExport = null;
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

  /* ================= handoff ================= */

  function buildPipelineParams() {
    if (state.mode === 'hard') {
      return { fill: state.fill, color: state.color.slice() };
    }
    return {
      sampleBand: 10,
      decoyType: state.decoyType,
      blockSize: state.blockSize
    };
  }

  function buildInterferenceConfig() {
    return {
      enabled: !!state.interference,
      alpha: state.alpha / 100,
      scale: state.scale,
      blur: state.blur,
      fullFrame: !!state.interferenceFull
    };
  }

  function glyphRenderer(spec) {
    var c = document.createElement('canvas');
    c.width = spec.width; c.height = spec.height;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = rgbCss(spec.background);
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < spec.glyphs.length; i++) {
      var g = spec.glyphs[i];
      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.rotate(g.rot);
      ctx.font = '700 ' + g.size + 'px "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = rgbCss(g.color);
      ctx.fillText(g.char, 0, 0);
      ctx.restore();
    }
    var data = ctx.getImageData(0, 0, c.width, c.height).data;
    c.width = 0; c.height = 0;
    return data;
  }

  async function processHandoff() {
    if (state.phase !== 'editing') return;
    if (!isProcessAllowed()) {
      toast(state.interference && !state.interferenceFull ? '请框选区域，或将范围改为全画面' : '请先框选至少一个区域', true);
      return;
    }
    if (!state.confirmPending) {
      state.confirmPending = true;
      updateHandoffUI();
      toast('再次点击确认打码');
      return;
    }
    state.confirmPending = false;
    state.phase = 'processing';
    applyPhaseUI();

    await nextTick(40);
    var W = state.width, H = state.height;
    var regions = state.regions.map(function (r) { return { x: r.x, y: r.y, w: r.w, h: r.h }; });
    var src = state.workPixels;
    if (!src || src.length !== W * H * 4) {
      state.phase = 'editing';
      applyPhaseUI();
      toast('工作副本不可用，请重新导入图片', true);
      return;
    }

    var audit = Core.createAudit();
    var newPixels;
    try {
      setProgress(45, '正在处理…');
      newPixels = Core.buildOutsideOnlyPixels({
        width: W, height: H, regions: regions, audit: audit,
        readSegment: function (x, y, lenBytes) {
          var start = (y * W + x) * 4;
          return src.subarray(start, start + lenBytes);
        }
      });
    } catch (err) {
      state.phase = 'editing';
      applyPhaseUI();
      toast('处理失败：' + err.message, true);
      return;
    }

    /* One-way handoff: overwrite and release the single working copy right here. */
    releaseWorkPixels();
    src = null;

    setProgress(70, '正在处理…');
    await nextTick(30);

    var result;
    var modeLog = state.mode + (state.interference ? '+interference' + (state.interferenceFull ? '-full' : '') : '');
    if (!regions.length && state.interference) modeLog = 'interference-full';
    try {
      var params = buildPipelineParams();
      var seeds = {
        decoy: Core.createSeed(),
        hard: Core.createSeed(),
        interference: Core.createSeed()
      };
      result = Core.decouplePixels({
        width: W, height: H, pixels: newPixels, regions: regions, mode: state.mode,
        params: params, interference: buildInterferenceConfig(),
        seeds: seeds, glyphRenderer: glyphRenderer, audit: audit
      });
    } catch (err) {
      state.canvasPixels = newPixels;
      state.audit = audit;
      state.phase = 'error';
      applyPhaseUI();
      logEvent('处理失败 · ' + modeLog + ' · v' + PARAMS_VERSION);
      toast('处理失败：' + err.message, true);
      return;
    }

    state.canvasPixels = newPixels;
    state.audit = audit;
    state.processResult = result;
    state.selected = -1;
    state.phase = 'locked';
    applyPhaseUI();

    logEvent('打码完成 · ' + modeLog + ' · v' + PARAMS_VERSION + ' · ' + (regions.length ? regions.length + ' 区域' : '全画面 · 0 区域'), regions);
    toast('打码完成');
    announce('打码完成，可以保存图片。');
  }

  /* ================= export ================= */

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
      if (state.phase === 'processing') { toast('正在处理，请稍候'); return; }
      if (state.exporting) { toast('正在保存，请稍候'); return; }
      resetSession();
      toast('已重置');
      announce('已重置');
    });

    els.processBtn.addEventListener('click', processHandoff);
    els.exportBtn.addEventListener('click', exportImage);

    els.marginRange.addEventListener('input', function () {
      if (state.phase !== 'editing') return;
      var next = parseInt(els.marginRange.value, 10);
      if (!isFinite(next) || next === state.margin) return;
      var old = state.margin;
      var delta = next - old;
      state.margin = next;
      els.marginOut.textContent = next + ' px';
      if (delta > 0) {
        state.regions = state.regions.map(function (r) { return Core.expandRect(r, delta, state.width, state.height); }).filter(Core.isValidRect);
      } else {
        var s = -delta;
        var kept = [];
        var newSelected = -1;
        for (var i = 0; i < state.regions.length; i++) {
          var r = state.regions[i];
          var nr = Core.clampRect({ x: r.x + s, y: r.y + s, w: r.w - 2 * s, h: r.h - 2 * s }, state.width, state.height);
          if (Core.isValidRect(nr)) {
            if (i === state.selected) newSelected = kept.length;
            kept.push(nr);
          } else if (i === state.selected) {
            newSelected = -1;
          }
        }
        state.regions = kept;
        state.selected = newSelected;
      }
      resetConfirm();
      refreshRegionUI();
      redraw();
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
    els.canvas.addEventListener('pointerdown', onPointerDown);
    els.canvas.addEventListener('pointermove', onPointerMove);
    els.canvas.addEventListener('pointerup', onPointerUp);
    els.canvas.addEventListener('pointercancel', onPointerCancel);

    /* keyboard */
    window.addEventListener('keydown', function (ev) {
      var t = ev.target;
      var tag = t && t.tagName ? t.tagName.toUpperCase() : '';
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable);
      if (ev.key === 'Escape') {
        if (state.phase === 'editing') {
          if (state.drawing || state.drag) { state.drawing = null; state.drag = null; redraw(); }
          else { state.selected = -1; state.confirmPending = false; renderRegionList(); redraw(); updateHandoffUI(); }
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
        regions: state.regions.map(function (r) { return { x: r.x, y: r.y, w: r.w, h: r.h }; }),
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
        exported: state.lastExport ? { format: state.lastExport.format, bytes: state.lastExport.bytes } : null
      };
    }
  };
})();
