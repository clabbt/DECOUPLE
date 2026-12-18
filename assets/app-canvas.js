/* DECOUPLE · app-canvas.js
 * Preview canvas module: offscreen base-layer cache, overlay redraw and region
 * pointer interaction (draw / move / resize).
 *
 * The base-layer cache rasterises the current pixel buffer (plus the editing veil)
 * once into an offscreen canvas. redraw() then only blits that canvas and repaints
 * overlays, so pointermove stays O(overlay) instead of O(W*H).
 */
(function (root) {
  'use strict';
  var NS = root.DecoupleApp = root.DecoupleApp || {};

  NS.createCanvas = function (ctx) {
    'use strict';

    var state = ctx.state, els = ctx.els, Core = ctx.Core;
    var clamp = ctx.clamp, effectiveRegions = ctx.effectiveRegions, baseFromEffective = ctx.baseFromEffective;
    var MIN_REGION_SIZE = ctx.MIN_REGION_SIZE;
    var renderRegionList = ctx.renderRegionList, updateHandoffUI = ctx.updateHandoffUI;
    var refreshRegionUI = ctx.refreshRegionUI, resetConfirm = ctx.resetConfirm;
    var logEvent = ctx.logEvent, announce = ctx.announce;

    var baseCache = { canvas: null, src: null, width: 0, height: 0, kind: '' };
    var redrawStats = { hits: 0, misses: 0 };

    function clearBaseCache() {
      if (baseCache.canvas) {
        try { baseCache.canvas.width = 0; baseCache.canvas.height = 0; } catch (e) { /* ignore */ }
      }
      baseCache.canvas = null;
      baseCache.src = null;
      baseCache.width = 0;
      baseCache.height = 0;
      baseCache.kind = '';
    }

    function baseLayer(src, W, H, kind) {
      if (baseCache.canvas && baseCache.src === src && baseCache.width === W && baseCache.height === H && baseCache.kind === kind) {
        redrawStats.hits++;
        return baseCache.canvas;
      }
      redrawStats.misses++;
      var c = baseCache.canvas || document.createElement('canvas');
      c.width = W;
      c.height = H;
      var bctx = c.getContext('2d');
      bctx.putImageData(new ImageData(src, W, H), 0, 0);
      if (kind === 'edit') {
        /* subtle veil to distinguish editing overlay from final pixels */
        bctx.save();
        bctx.fillStyle = 'rgba(26,26,58,0.10)';
        bctx.fillRect(0, 0, W, H);
        bctx.restore();
      }
      baseCache.canvas = c;
      baseCache.src = src;
      baseCache.width = W;
      baseCache.height = H;
      baseCache.kind = kind;
      return c;
    }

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
      var editing = p === 'editing' || p === 'processing';
      var base = baseLayer(src, W, H, editing ? 'edit' : 'final');
      var ctx2d = els.canvas.getContext('2d');
      ctx2d.drawImage(base, 0, 0);

      var regions = effectiveRegions();
      if (!regions.length && !state.drawing) return;
      var lw = Math.max(2, Math.round(Math.min(W, H) / 320) + 1);
      var hs = handleSize();

      for (var i = 0; i < regions.length; i++) {
        var r = regions[i];
        var sel = i === state.selected && state.phase === 'editing';
        ctx2d.save();
        ctx2d.fillStyle = sel ? 'rgba(255,58,56,0.30)' : 'rgba(255,58,56,0.16)';
        ctx2d.fillRect(r.x, r.y, r.w, r.h);
        ctx2d.lineWidth = sel ? lw + 1 : lw;
        ctx2d.strokeStyle = sel ? '#1a1a3a' : '#ff3a38';
        if (state.phase !== 'editing') ctx2d.setLineDash([Math.max(4, lw * 2.5), Math.max(3, lw * 1.8)]);
        ctx2d.strokeRect(r.x + ctx2d.lineWidth / 2, r.y + ctx2d.lineWidth / 2, Math.max(0, r.w - ctx2d.lineWidth), Math.max(0, r.h - ctx2d.lineWidth));
        ctx2d.restore();
      }

      if (state.phase === 'editing' && state.selected >= 0 && regions[state.selected]) {
        var sr = regions[state.selected];
        var pts = handlePoints(sr);
        var names = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
        for (var k = 0; k < names.length; k++) {
          var hp = pts[names[k]];
          ctx2d.save();
          ctx2d.fillStyle = '#f4ead3';
          ctx2d.strokeStyle = '#1a1a3a';
          ctx2d.lineWidth = Math.max(1.5, lw * 0.75);
          ctx2d.fillRect(hp[0] - hs / 2, hp[1] - hs / 2, hs, hs);
          ctx2d.strokeRect(hp[0] - hs / 2, hp[1] - hs / 2, hs, hs);
          ctx2d.restore();
        }
      }

      if (state.drawing) {
        var d = state.drawing;
        var x0 = Math.min(d.x0, d.x1), y0 = Math.min(d.y0, d.y1);
        var dw = Math.abs(d.x1 - d.x0), dh = Math.abs(d.y1 - d.y0);
        ctx2d.save();
        ctx2d.fillStyle = 'rgba(26,26,58,0.16)';
        ctx2d.fillRect(x0, y0, dw, dh);
        ctx2d.strokeStyle = '#1a1a3a';
        ctx2d.lineWidth = lw;
        ctx2d.setLineDash([Math.max(5, lw * 2.5), Math.max(4, lw * 2)]);
        ctx2d.strokeRect(x0 + lw / 2, y0 + lw / 2, Math.max(0, dw - lw), Math.max(0, dh - lw));
        ctx2d.restore();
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
      var regions = effectiveRegions();
      for (var i = regions.length - 1; i >= 0; i--) {
        var r = regions[i];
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
      var regions = effectiveRegions();
      if (state.selected >= 0 && regions[state.selected]) {
        var h = hitHandle(cp.x, cp.y, regions[state.selected], thX, thY);
        if (h) {
          state.drag = { type: 'resize', handle: h, index: state.selected, orig: Object.assign({}, regions[state.selected]) };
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
          var o = drag.orig, minEff = MIN_REGION_SIZE + 2 * state.margin;
          var x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
          var hd = drag.handle;
          if (hd.indexOf('w') >= 0) x0 = clamp(Math.round(cp.x), 0, Math.max(0, x1 - minEff));
          if (hd.indexOf('e') >= 0) x1 = clamp(Math.round(cp.x), Math.min(state.width, x0 + minEff), state.width);
          if (hd.indexOf('n') >= 0) y0 = clamp(Math.round(cp.y), 0, Math.max(0, y1 - minEff));
          if (hd.indexOf('s') >= 0) y1 = clamp(Math.round(cp.y), Math.min(state.height, y0 + minEff), state.height);
          state.regions[drag.index] = baseFromEffective({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
        }
        redraw();
        return;
      }
      /* hover cursor */
      var thX = 10 * cp.scaleX, thY = 10 * cp.scaleY;
      var cur = 'crosshair';
      var regions = effectiveRegions();
      if (state.selected >= 0 && regions[state.selected]) {
        var hh = hitHandle(cp.x, cp.y, regions[state.selected], thX, thY);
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
        if (rw >= MIN_REGION_SIZE && rh >= MIN_REGION_SIZE) {
          var baseRect = { x: rx, y: ry, w: rw, h: rh };
          var expanded = Core.expandRect(baseRect, state.margin, state.width, state.height);
          if (Core.isValidRect(expanded)) {
            state.regions.push(baseRect);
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
      try { els.canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      if (state.drawing) { state.drawing = null; redraw(); }
      if (state.drag) { state.drag = null; refreshRegionUI(); redraw(); }
    }

    function attach(canvas) {
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerCancel);
    }

    function stats() {
      return { cacheHits: redrawStats.hits, cacheMisses: redrawStats.misses, cached: !!baseCache.src };
    }

    return { redraw: redraw, clearBaseCache: clearBaseCache, stats: stats, attach: attach };
  };
})(window);
