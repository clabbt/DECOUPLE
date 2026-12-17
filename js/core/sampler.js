/* DECOUPLE core · sampler.js
 * Environment sampling is strictly OUTSIDE the region being redacted.
 * Every candidate patch is checked against all regions BEFORE readPatch is called.
 * The sampler never receives the work-copy image; callers pass a reader bound to the
 * already-cut new canvas (which has no original region pixels).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./geometry.js'));
  } else {
    root.Decouple = root.Decouple || {};
    Object.assign(root.Decouple, factory(root.Decouple));
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (G) {
  'use strict';

  var PATCH = 5;
  var DEFAULT_ENV = { count: 0, palette: [[128, 128, 128], [160, 160, 160], [96, 96, 96]], meanLum: 128, stdLum: 16, meanContrast: 8, samplePoints: [] };

  function luminance(r, g, b) { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }

  function nearRegionBand(patch, rect, band) {
    return patch.x < rect.x + rect.w + band && patch.x + patch.w > rect.x - band &&
           patch.y < rect.y + rect.h + band && patch.y + patch.h > rect.y - band;
  }

  function shuffle(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = rng.int(0, i);
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function sampleEnvironment(opts) {
    var width = opts.width, height = opts.height, rect = opts.rect, regions = opts.regions;
    var readPatch = opts.readPatch, rng = opts.rng;
    var band = opts.band == null ? 10 : Math.max(0, Math.round(opts.band));
    var maxSamples = opts.maxSamples == null ? 96 : opts.maxSamples;

    function tryCollect(useBand) {
      var samples = [];
      var used = Object.create(null);
      var candidates = [];
      var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
      var radii = [useBand, useBand * 2, useBand * 3, useBand * 5, useBand * 8];
      var dirs = 24;
      for (var ri = 0; ri < radii.length; ri++) {
        var rad = radii[ri];
        for (var di = 0; di < dirs; di++) {
          var a = (di / dirs) * Math.PI * 2 + rng.next() * 0.2;
          var px = Math.round(cx + Math.cos(a) * (rect.w / 2 + rad) - PATCH / 2);
          var py = Math.round(cy + Math.sin(a) * (rect.h / 2 + rad) - PATCH / 2);
          candidates.push([px, py]);
        }
      }
      for (var sc = 0; sc < 140; sc++) {
        candidates.push([
          rng.int(0, Math.max(0, width - PATCH)),
          rng.int(0, Math.max(0, height - PATCH))
        ]);
      }
      shuffle(candidates, rng);
      var guard = useBand;
      for (var c = 0; c < candidates.length && samples.length < maxSamples; c++) {
        var x = candidates[c][0], y = candidates[c][1];
        if (x < 0 || y < 0 || x + PATCH > width || y + PATCH > height) continue;
        var patch = { x: x, y: y, w: PATCH, h: PATCH };
        if (guard > 0 && nearRegionBand(patch, rect, guard)) continue;
        var blocked = false;
        for (var rIdx = 0; rIdx < regions.length; rIdx++) {
          if (G.rectsIntersect(patch, regions[rIdx])) { blocked = true; break; }
        }
        if (blocked) continue;
        var key = x + ':' + y;
        if (used[key]) continue;
        used[key] = true;
        var data = readPatch(x, y, PATCH, PATCH);
        if (!data || data.length !== PATCH * PATCH * 4) continue;
        var sr = 0, sg = 0, sb = 0, sl = 0;
        for (var p = 0; p < PATCH * PATCH; p++) {
          var rr = data[p * 4], gg = data[p * 4 + 1], bb = data[p * 4 + 2];
          sr += rr; sg += gg; sb += bb; sl += luminance(rr, gg, bb);
        }
        var n = PATCH * PATCH;
        var mr = sr / n, mg = sg / n, mb = sb / n, ml = sl / n;
        if (guard > 0 && nearRegionBand(patch, rect, guard)) continue;
        var varSum = 0;
        for (var q = 0; q < n; q++) {
          var dl = luminance(data[q * 4], data[q * 4 + 1], data[q * 4 + 2]) - ml;
          varSum += dl * dl;
        }
        samples.push({
          x: x, y: y, r: mr, g: mg, b: mb, lum: ml,
          contrast: Math.sqrt(varSum / n)
        });
      }
      return samples;
    }

    var samples = tryCollect(band);
    if (samples.length === 0 && band > 0) samples = tryCollect(0);
    if (samples.length === 0) return Object.assign({}, DEFAULT_ENV, { samplePoints: [] });

    var sumL = 0, sumC = 0;
    for (var i = 0; i < samples.length; i++) { sumL += samples[i].lum; sumC += samples[i].contrast; }
    var meanLum = sumL / samples.length;
    var vsum = 0;
    for (var j = 0; j < samples.length; j++) { var d = samples[j].lum - meanLum; vsum += d * d; }
    var stdLum = Math.sqrt(vsum / samples.length);
    var meanContrast = sumC / samples.length;

    /* Palette: sample colors sorted by luminance, picked across quantiles. */
    var sorted = samples.slice().sort(function (a, b) { return a.lum - b.lum; });
    var palette = [];
    var want = Math.min(12, sorted.length);
    for (var k = 0; k < want; k++) {
      var idx = want === 1 ? 0 : Math.round(k * (sorted.length - 1) / (want - 1));
      var s = sorted[idx];
      palette.push([Math.round(s.r), Math.round(s.g), Math.round(s.b)]);
    }

    return {
      count: samples.length,
      band: band,
      palette: palette,
      meanLum: meanLum,
      stdLum: stdLum,
      meanContrast: meanContrast,
      samplePoints: samples.map(function (s) { return { x: s.x, y: s.y, w: PATCH, h: PATCH }; })
    };
  }

  return { sampleEnvironment: sampleEnvironment, luminance: luminance, SAMPLE_PATCH: PATCH };
});
