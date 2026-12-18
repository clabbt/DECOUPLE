/* DECOUPLE core · worker-bootstrap.js
 * Entry point appended after the UMD core modules to build the Blob Worker source.
 * It is never loaded by index.html directly; tools/build-worker.cjs concatenates
 * rng/geometry/sampler/decoy/filters/pipeline + this file into
 * assets/core-worker-source.js (a JS string that the page turns into a Blob URL).
 *
 * Contract with the page (assets/app-engine.js):
 *   request : { type: 'process', id, width, height, workBuffer, regions, mode, params, seeds, interference }
 *   progress: { type: 'progress', id, stage, done, total }
 *   done    : { type: 'done', id, buffer, result, audit }
 *   error   : { type: 'error', id, stage: 'handoff'|'preflight'|'decouple', fallback, message, audit, buffer }
 *
 * Memory: the Worker receives the transferred copy of the working image and uses it
 * as the replacement canvas in place. zeroRegionsInPlace() write-clears region pixels
 * (never reading them) and keeps outside pixels untouched, so no second full-frame
 * canvas is allocated. The same buffer is transferred back on success.
 */
(function () {
  'use strict';

  function rgbCss(c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; }

  /* Glyph decoys need font rasterisation. OffscreenCanvas 2D supports the same
   * fillText/getImageData calls as the DOM canvas used by the main-thread path. */
  function makeOffscreenGlyphRenderer() {
    if (typeof OffscreenCanvas !== 'function') throw new Error('OffscreenCanvas is not available in this worker');
    return function (spec) {
      var c = new OffscreenCanvas(spec.width, spec.height);
      var ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('OffscreenCanvas 2D context is unavailable');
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
    };
  }

  self.onmessage = function (ev) {
    var msg = ev && ev.data;
    if (!msg || msg.type !== 'process') return;
    var id = msg.id;
    var D = self.Decouple;
    var audit = D.createAudit();
    var pixels = null;
    var stage = 'handoff';
    var W = msg.width, H = msg.height;
    var regions = msg.regions || [];

    function progress(stageName, done, total) {
      self.postMessage({ type: 'progress', id: id, stage: stageName, done: done, total: total });
    }

    try {
      if (typeof W !== 'number' || typeof H !== 'number' || !msg.workBuffer) {
        throw new Error('invalid worker payload');
      }
      pixels = new Uint8ClampedArray(msg.workBuffer);
      if (pixels.length !== W * H * 4) throw new Error('pixel buffer size mismatch');

      /* In-place handoff: region pixels are overwritten with zeros (write-only,
       * never read); outside pixels are untouched. The buffer becomes the new canvas. */
      D.zeroRegionsInPlace({ width: W, height: H, pixels: pixels, regions: regions, audit: audit });
      progress('handoff', 1, 1);

      /* Environment capability check: glyph decoys need OffscreenCanvas 2D. If it
       * is missing or unusable, report a fallback so the host can run the same job
       * on its DOM-canvas path instead of failing the user's operation. */
      stage = 'preflight';
      var needGlyphs = msg.mode === 'decoy' && msg.params && msg.params.decoyType === 'glyphs';
      var glyphRenderer = needGlyphs ? makeOffscreenGlyphRenderer() : null;

      stage = 'decouple';
      var result = D.decouplePixels({
        width: W, height: H, pixels: pixels, regions: regions, mode: msg.mode,
        params: msg.params, interference: msg.interference, seeds: msg.seeds,
        glyphRenderer: glyphRenderer || undefined,
        audit: audit,
        onProgress: function (stageName, done, total) { progress(stageName, done, total); }
      });

      self.postMessage({
        type: 'done', id: id, buffer: pixels.buffer, result: result, audit: audit
      }, [pixels.buffer]);
    } catch (err) {
      /* Only hand the partial replacement canvas back when it was already built;
       * a failed preflight/handoff leaves the main thread's work copy intact so the
       * user can return to editing (or fall back to the DOM renderer). */
      var preflight = stage === 'preflight';
      var canTransfer = stage === 'decouple' && pixels && pixels.buffer && pixels.buffer.byteLength > 0;
      var payload = {
        type: 'error', id: id, stage: stage, fallback: preflight,
        message: String(err && err.message ? err.message : err),
        audit: audit, buffer: canTransfer ? pixels.buffer : null
      };
      if (canTransfer) self.postMessage(payload, [pixels.buffer]);
      else self.postMessage(payload);
    }
  };
})();
