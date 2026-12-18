/* DECOUPLE core · filters.js
 * Hard fill, box pixelate, and the optional directional pseudo-texture interference layer.
 * All functions operate only on the already-cut new canvas pixels.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./rng.js'));
  else { root.Decouple = root.Decouple || {}; Object.assign(root.Decouple, factory(root.Decouple)); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
  'use strict';

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clamp255(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }
  function lum(r, g, b) { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }

  /* The interference field evaluates two sine waves per pixel. On a 4K frame
   * that is ~16M Math.sin calls on the UI thread. A shared 8192-entry lookup
   * table keeps the same waveform (phase quantised to ~0.044 degrees) while
   * removing almost all of that cost. */
  var SIN_BITS = 13, SIN_SIZE = 1 << SIN_BITS, SIN_MASK = SIN_SIZE - 1;
  var SIN_TABLE = new Float32Array(SIN_SIZE);
  for (var si = 0; si < SIN_SIZE; si++) SIN_TABLE[si] = Math.sin(si * Math.PI * 2 / SIN_SIZE);
  function fastSin(x) {
    return SIN_TABLE[Math.round(x * (SIN_SIZE / (Math.PI * 2))) & SIN_MASK];
  }

  function fillHard(data, width, height, rect, params, rng) {
    params = params || {};
    var solid = params.fill !== 'noise';
    var color = params.color || [26, 26, 58];
    for (var y = rect.y; y < rect.y + rect.h; y++) {
      for (var x = rect.x; x < rect.x + rect.w; x++) {
        var i = (y * width + x) * 4;
        if (solid) {
          data[i] = color[0]; data[i + 1] = color[1]; data[i + 2] = color[2]; data[i + 3] = 255;
        } else {
          /* pure noise: uniform random bytes from the independent RNG stream */
          data[i] = rng.int(0, 255); data[i + 1] = rng.int(0, 255); data[i + 2] = rng.int(0, 255); data[i + 3] = 255;
        }
      }
    }
  }

  function pixelateRegion(data, width, height, rect, blockSize) {
    var bs = Math.max(2, Math.round(blockSize || 12));
    for (var by = rect.y; by < rect.y + rect.h; by += bs) {
      var bh = Math.min(bs, rect.y + rect.h - by);
      for (var bx = rect.x; bx < rect.x + rect.w; bx += bs) {
        var bw = Math.min(bs, rect.x + rect.w - bx);
        var sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
        for (var y = by; y < by + bh; y++) {
          var row = y * width;
          for (var x = bx; x < bx + bw; x++) {
            var i = (row + x) * 4;
            sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; sa += data[i + 3]; n++;
          }
        }
        var ar = Math.round(sr / n), ag = Math.round(sg / n), ab = Math.round(sb / n), aa = Math.round(sa / n);
        for (var yy = by; yy < by + bh; yy++) {
          for (var xx = bx; xx < bx + bw; xx++) {
            var j = (yy * width + xx) * 4;
            data[j] = ar; data[j + 1] = ag; data[j + 2] = ab; data[j + 3] = aa;
          }
        }
      }
    }
  }

  function boxBlur(field, w, h, radius) {
    var r = Math.round(radius || 0);
    if (r <= 0 || w <= 0 || h <= 0) return field;
    /* Separable box blur with a sliding window: each pass visits every cell once
     * instead of once per radius step, so the cost is O(w*h) rather than O(w*h*r).
     * Two buffers are kept (horizontal result in tmp, vertical result in field).
     * Running sums are kept in double precision; values differ from the old
     * per-radius accumulation only at floating-point rounding level. */
    var tmp = new Float32Array(field.length);
    var x, y, k, sum, count, lo, hi, add, remove;
    for (y = 0; y < h; y++) {
      var row = y * w;
      sum = 0;
      var top = Math.min(r, w - 1);
      for (k = 0; k <= top; k++) sum += field[row + k];
      for (x = 0; x < w; x++) {
        lo = x - r; if (lo < 0) lo = 0;
        hi = x + r; if (hi > w - 1) hi = w - 1;
        tmp[row + x] = sum / (hi - lo + 1);
        if (x + 1 < w) {
          add = x + r + 1;
          if (add < w) sum += field[row + add];
          remove = x - r;
          if (remove >= 0) sum -= field[row + remove];
        }
      }
    }
    for (x = 0; x < w; x++) {
      sum = 0;
      var topV = Math.min(r, h - 1);
      for (k = 0; k <= topV; k++) sum += tmp[k * w + x];
      for (y = 0; y < h; y++) {
        lo = y - r; if (lo < 0) lo = 0;
        hi = y + r; if (hi > h - 1) hi = h - 1;
        field[y * w + x] = sum / (hi - lo + 1);
        if (y + 1 < h) {
          add = y + r + 1;
          if (add < h) sum += tmp[add * w + x];
          remove = y - r;
          if (remove >= 0) sum -= tmp[remove * w + x];
        }
      }
    }
    return field;
  }

  function makeInterferenceField(w, h, params, rng) {
    var scale = clamp(params && params.scale != null ? params.scale : 4, 2, 12);
    var blur = clamp(params && params.blur != null ? params.blur : 1, 0, 3);
    var direction = rng.range(0, Math.PI * 2);
    var direction2 = direction + rng.range(0.35, 0.8) * (rng.next() < 0.5 ? -1 : 1);
    var phase1 = rng.range(0, Math.PI * 2), phase2 = rng.range(0, Math.PI * 2);
    var lambda1 = Math.max(3, scale * 2.6), lambda2 = Math.max(6, scale * 6.2);
    var gridCell = Math.max(2, scale * 2);
    var cell = Math.max(2, scale * 2.2);
    var gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2;
    var lattice = new Float32Array(gw * gh);
    for (var li = 0; li < lattice.length; li++) lattice[li] = rng.range(-1, 1);
    var raw = new Float32Array(w * h);
    var cos1 = Math.cos(direction), sin1 = Math.sin(direction);
    var cos2 = Math.cos(direction2), sin2 = Math.sin(direction2);
    var w1 = 2 * Math.PI / lambda1, w2 = 2 * Math.PI / lambda2;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var wave1 = fastSin((x * cos1 + y * sin1) * w1 + phase1);
        var wave2 = fastSin((x * cos2 + y * sin2) * w2 + phase2);
        var fx = x / cell, fy = y / cell;
        var ix = Math.floor(fx), iy = Math.floor(fy);
        var tx = fx - ix, ty = fy - iy;
        tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
        var v00 = lattice[iy * gw + ix], v10 = lattice[iy * gw + ix + 1];
        var v01 = lattice[(iy + 1) * gw + ix], v11 = lattice[(iy + 1) * gw + ix + 1];
        var blocks = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
        var grid = ((Math.floor(x / gridCell) + Math.floor(y / gridCell)) & 1) ? 1 : -1;
        raw[y * w + x] = 0.55 * wave1 + 0.32 * wave2 + 0.40 * blocks + 0.14 * grid;
      }
    }
    var out = boxBlur(raw, w, h, blur);
    var maxAbs = 0;
    for (var i = 0; i < out.length; i++) { var a = Math.abs(out[i]); if (a > maxAbs) maxAbs = a; }
    if (maxAbs > 1e-6) for (var j = 0; j < out.length; j++) out[j] /= maxAbs;
    return { field: out, direction: direction, scale: scale, blur: blur };
  }

  /* Luminance-space overlay: adds a luminance offset and keeps chroma (pixel - Y). */
  function applyInterference(data, width, height, rects, params, rng) {
    params = params || {};
    var alpha = clamp(params.alpha != null ? params.alpha : 0.08, 0, 1);
    if (alpha <= 0) return [];
    var meta = [];
    for (var ri = 0; ri < rects.length; ri++) {
      var rect = rects[ri];
      var gen = makeInterferenceField(rect.w, rect.h, params, rng.fork(9001 + ri * 37));
      meta.push({ direction: gen.direction, scale: gen.scale, blur: gen.blur });
      var field = gen.field;
      for (var yy = 0; yy < rect.h; yy++) {
        for (var xx = 0; xx < rect.w; xx++) {
          var idx = (rect.y + yy) * width + (rect.x + xx);
          var i = idx * 4;
          var yOld = lum(data[i], data[i + 1], data[i + 2]);
          var delta = alpha * 255 * field[yy * rect.w + xx];
          var yNew = clamp(yOld + delta, 0, 255);
          var k = yNew - yOld;
          data[i] = clamp255(data[i] + k);
          data[i + 1] = clamp255(data[i + 1] + k);
          data[i + 2] = clamp255(data[i + 2] + k);
        }
      }
    }
    return meta;
  }

  return {
    fillHard: fillHard, pixelateRegion: pixelateRegion, boxBlur: boxBlur,
    makeInterferenceField: makeInterferenceField, applyInterference: applyInterference
  };
});
