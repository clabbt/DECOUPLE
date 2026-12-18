/* DECOUPLE core · pipeline.js
 * One-way handoff + region processing on the replacement canvas.
 *
 * DATA CONTRACT
 *  - buildOutsideOnlyPixels(): reads the work copy ONLY through on-demand outside segments.
 *    A zero-filled new canvas receives outside pixels; region pixels are never copied.
 *  - zeroRegionsInPlace(): the Worker fast path. It never reads region pixels either:
 *    it write-only clears the normalised region rects in the transferred work copy and
 *    computes the same outside-copy audit counters. The buffer then becomes the
 *    replacement canvas, so the Worker needs only ONE full pixel buffer.
 *  - Region processing (decoy / pixelate / interference / hard fill) only ever receives:
 *    the replacement canvas pixels, the rects, and params. There is no full image / original array,
 *    no cross-step snapshot, and no undo/history.
 *  - Decoy environment statistics come from sampler.sampleEnvironment(), whose reader rejects
 *    any patch intersecting a region.
 *  - Regions are normalised once by normalizeRegions(): non-positive rects are dropped and
 *    every rect is rounded to integer pixel edges with Math.round (see geometry.clampRect).
 *    Callers that need sub-pixel geometry must align rectangles themselves.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./rng.js'), require('./geometry.js'), require('./sampler.js'), require('./decoy.js'), require('./filters.js'));
  } else {
    root.Decouple = root.Decouple || {};
    var D = root.Decouple;
    Object.assign(D, factory(D, D, D, D, D));
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R, G, S, Decoy, F) {
  'use strict';

  /* Optional progress hook used by the Worker wrapper (and harmless when absent). */
  function progress(opts, stage, done, total) {
    if (opts && typeof opts.onProgress === 'function') {
      try { opts.onProgress(stage, done, total); } catch (e) { /* progress must never break processing */ }
    }
  }

  /* Single definition of region semantics shared by handoff, in-place handoff and decouple. */
  function normalizeRegions(regions, width, height) {
    return (regions || []).map(function (r) { return G.clampRect(r, width, height); }).filter(G.isValidRect);
  }

  function createAudit() {
    return {
      outsidePixelsCopied: 0, outsideSegmentsRead: 0,
      regionPixelsRead: 0, sampleReads: 0, blockedReads: 0, violations: []
    };
  }

  /* Generator form: yields { stage:'handoff', done, total } every few scanlines so an
   * async driver can paint progress (main-thread fallback) while the sync API just
   * drains the generator without yielding. */
  function* buildOutsideOnlySteps(opts) {
    var width = opts.width, height = opts.height;
    var regions = normalizeRegions(opts.regions, width, height);
    var readSegment = opts.readSegment;
    var audit = opts.audit || createAudit();
    var out = new Uint8ClampedArray(width * height * 4); /* zero-filled; regions stay untouched */
    var rowsPerYield = Math.max(1, Math.floor(opts.rowsPerYield || Math.max(8, 1000000 / Math.max(1, width))));
    for (var y = 0; y < height; y++) {
      var intervals = G.outsideIntervals(y, regions, width);
      for (var k = 0; k < intervals.length; k++) {
        var x0 = intervals[k][0], x1 = intervals[k][1];
        var len = (x1 - x0) * 4;
        if (len <= 0) continue;
        var seg = { x: x0, y: y, w: x1 - x0, h: 1 };
        for (var ri = 0; ri < regions.length; ri++) {
          if (G.rectsIntersect(seg, regions[ri])) {
            audit.regionPixelsRead += G.intersectArea(seg, regions[ri]);
            audit.violations.push('seg@' + x0 + ',' + y);
            throw new Error('data contract violation: outside segment intersects a region');
          }
        }
        var bytes = readSegment(x0, y, len);
        if (!bytes || bytes.length !== len) throw new Error('readSegment returned unexpected length');
        out.set(bytes, (y * width + x0) * 4);
        audit.outsidePixelsCopied += (x1 - x0);
        audit.outsideSegmentsRead++;
      }
      if ((y + 1) % rowsPerYield === 0 || y === height - 1) {
        yield { stage: 'handoff', done: y + 1, total: height };
      }
    }
    return out;
  }

  function buildOutsideOnlyPixels(opts) {
    var gen = buildOutsideOnlySteps(opts);
    var step = gen.next();
    while (!step.done) step = gen.next();
    return step.value;
  }

  async function buildOutsideOnlyPixelsAsync(opts) {
    var gen = buildOutsideOnlySteps(opts);
    var onYield = opts && typeof opts.onYield === 'function' ? opts.onYield : null;
    var step = gen.next();
    while (!step.done) {
      var ev = step.value;
      progress(opts, ev.stage, ev.done, ev.total);
      if (onYield) await onYield(ev);
      step = gen.next();
    }
    return step.value;
  }

  /* Worker fast path: write-only zero-fill of region pixels in the transferred work copy.
   * Outside pixels stay in place, so the input buffer itself becomes the replacement
   * canvas. No region byte is ever read; outside copy counters match the copying path. */
  function zeroRegionsInPlace(opts) {
    var width = opts.width, height = opts.height, pixels = opts.pixels;
    var audit = opts.audit || createAudit();
    if (!pixels || pixels.length !== width * height * 4) throw new Error('pixel buffer size mismatch');
    var regions = normalizeRegions(opts.regions, width, height);
    for (var y = 0; y < height; y++) {
      var intervals = G.outsideIntervals(y, regions, width);
      for (var k = 0; k < intervals.length; k++) {
        var len = intervals[k][1] - intervals[k][0];
        if (len <= 0) continue;
        audit.outsidePixelsCopied += len;
        audit.outsideSegmentsRead++;
      }
    }
    for (var i = 0; i < regions.length; i++) {
      var r = regions[i];
      for (var yy = r.y; yy < r.y + r.h; yy++) {
        var start = (yy * width + r.x) * 4;
        pixels.fill(0, start, start + r.w * 4);
      }
    }
    return regions;
  }

  /* Reader bound to the cut canvas. Rejects any patch that touches a region. */
  function makePatchReader(pixels, width, height, regions, audit) {
    return function readPatch(x, y, w, h) {
      if (x < 0 || y < 0 || x + w > width || y + h > height) throw new Error('sample patch out of bounds');
      var pr = { x: x, y: y, w: w, h: h };
      for (var i = 0; i < regions.length; i++) {
        if (G.rectsIntersect(pr, regions[i])) {
          /* Count the overlapping pixels we REFUSED to read. Without this the
           * regionPixelsRead metric is permanently zero and can never detect a
           * regression that actually pulls region pixels into a decoy. */
          audit.regionPixelsRead += G.intersectArea(pr, regions[i]);
          audit.blockedReads++;
          throw new Error('data contract violation: patch intersects a region');
        }
      }
      audit.sampleReads++;
      var data = new Uint8ClampedArray(w * h * 4);
      for (var row = 0; row < h; row++) {
        var src = ((y + row) * width + x) * 4;
        data.set(pixels.subarray(src, src + w * 4), row * w * 4);
      }
      return data;
    };
  }

  function* decoupleSteps(opts) {
    var width = opts.width, height = opts.height, pixels = opts.pixels;
    var mode = opts.mode || 'hard';
    var params = opts.params || {};
    var seeds = opts.seeds || {};
    var audit = opts.audit || createAudit();
    if (!pixels || pixels.length !== width * height * 4) throw new Error('pixel buffer size mismatch');
    if (mode !== 'hard' && mode !== 'decoy') throw new Error('unknown mode: ' + mode);

    var regions = normalizeRegions(opts.regions, width, height);
    var baseDecoySeed = seeds.decoy != null ? seeds.decoy : 0xDEC0DE;
    var baseHardSeed = seeds.hard != null ? seeds.hard : baseDecoySeed;
    var regionInfo = [];

    /* Standalone optional interference layer: independent of the base masking method. */
    var interference = null;
    if (opts.interference && opts.interference.enabled) {
      var iAlpha = opts.interference.alpha != null ? opts.interference.alpha : 0.08;
      if (iAlpha > 0) {
        interference = {
          alpha: iAlpha,
          scale: opts.interference.scale,
          blur: opts.interference.blur,
          fullFrame: !!opts.interference.fullFrame
        };
      }
    }

    if (mode === 'hard') {
      /* hard erase: no outside sampling at all */
      if (regions.length) yield { stage: 'regions', done: 0, total: regions.length };
      for (var h = 0; h < regions.length; h++) {
        var hr = regions[h];
        F.fillHard(pixels, width, height, hr, params, R.createRng(R.mixSeed(baseHardSeed, 31337 + h * 97)));
        regionInfo.push({ x: hr.x, y: hr.y, w: hr.w, h: hr.h, sampleCount: 0, decoyType: params.fill === 'noise' ? 'noise' : 'solid' });
        yield { stage: 'regions', done: h + 1, total: regions.length };
      }
    } else {
      var readPatch = makePatchReader(pixels, width, height, regions, audit);
      var envs = [];
      if (regions.length) yield { stage: 'sample', done: 0, total: regions.length };
      for (var i = 0; i < regions.length; i++) {
        var env = S.sampleEnvironment({
          width: width, height: height, regions: regions, rect: regions[i], readPatch: readPatch,
          rng: R.createRng(R.mixSeed(baseDecoySeed, 7919 + i * 131)),
          band: params.sampleBand == null ? 10 : params.sampleBand
        });
        envs.push(env);
        yield { stage: 'sample', done: i + 1, total: regions.length };
      }

      /* Phase 1 — build every decoy layer independently from outside stats + outside patches. */
      var layers = [];
      var type = params.decoyType || 'blocks';
      if (regions.length) yield { stage: 'decoy', done: 0, total: regions.length };
      for (var j = 0; j < regions.length; j++) {
        var rect = regions[j];
        var useType = type;
        var patches = null;
        if (useType === 'texture') {
          patches = envs[j].samplePoints.slice(0, 8).map(function (sp) { return { w: sp.w, h: sp.h, data: readPatch(sp.x, sp.y, sp.w, sp.h) }; });
          if (!patches.length) useType = 'blocks';
        }
        var decoy = Decoy.generateDecoy({
          rect: rect, env: envs[j], type: useType,
          rng: R.createRng(R.mixSeed(baseDecoySeed, 104729 + j * 257)),
          glyphRenderer: opts.glyphRenderer, patches: patches
        });
        layers.push({ rect: rect, decoy: decoy, decoyType: useType });
        yield { stage: 'decoy', done: j + 1, total: regions.length };
      }

      /* Phase 2 — paste decoy into the new canvas and pixelate. */
      if (layers.length) yield { stage: 'regions', done: 0, total: layers.length };
      for (var k = 0; k < layers.length; k++) {
        var ly = layers[k], rr = ly.rect;
        for (var row = 0; row < rr.h; row++) {
          pixels.set(ly.decoy.subarray(row * rr.w * 4, (row + 1) * rr.w * 4), ((rr.y + row) * width + rr.x) * 4);
        }
        F.pixelateRegion(pixels, width, height, rr, params.blockSize || 12);
        regionInfo.push({
          x: rr.x, y: rr.y, w: rr.w, h: rr.h, sampleCount: envs[k].count, decoyType: ly.decoyType
        });
        /* Drop the layer as soon as it is baked in so the GC can reclaim region-sized buffers. */
        ly.decoy = null;
        yield { stage: 'regions', done: k + 1, total: layers.length };
      }
    }

    var interferenceMeta = [];
    if (interference) {
      var targetRects = interference.fullFrame ? [{ x: 0, y: 0, w: width, h: height }] : regions;
      if (targetRects.length) {
        var interBase = seeds.interference != null ? seeds.interference : ((mode === 'decoy' ? baseDecoySeed : baseHardSeed) ^ 0x5A5A5A5A);
        yield { stage: 'interference', done: 0, total: 1 };
        interferenceMeta = F.applyInterference(
          pixels, width, height, targetRects, interference,
          R.createRng(R.mixSeed(interBase, 224737))
        );
        yield { stage: 'interference', done: 1, total: 1 };
        for (var mi = 0; mi < interferenceMeta.length; mi++) {
          interferenceMeta[mi].scope = interference.fullFrame ? 'full' : 'regions';
        }
      }
    }
    return { audit: audit, mode: mode, regions: regionInfo, interference: interferenceMeta };
  }

  function decouplePixels(opts) {
    var gen = decoupleSteps(opts);
    var step = gen.next();
    while (!step.done) {
      var ev = step.value;
      progress(opts, ev.stage, ev.done, ev.total);
      step = gen.next();
    }
    return step.value;
  }

  /* Async driver: reports each progress event, then awaits opts.onYield before the next
   * slice. The sync API and the Worker keep using decouplePixels() (no yielding). */
  async function decouplePixelsAsync(opts) {
    var gen = decoupleSteps(opts);
    var onYield = opts && typeof opts.onYield === 'function' ? opts.onYield : null;
    var step = gen.next();
    while (!step.done) {
      var ev = step.value;
      progress(opts, ev.stage, ev.done, ev.total);
      if (onYield) await onYield(ev);
      step = gen.next();
    }
    return step.value;
  }

  return {
    createAudit: createAudit, normalizeRegions: normalizeRegions,
    buildOutsideOnlyPixels: buildOutsideOnlyPixels, buildOutsideOnlyPixelsAsync: buildOutsideOnlyPixelsAsync,
    zeroRegionsInPlace: zeroRegionsInPlace,
    makePatchReader: makePatchReader, decouplePixels: decouplePixels, decouplePixelsAsync: decouplePixelsAsync
  };
});
