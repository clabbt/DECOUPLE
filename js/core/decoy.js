/* DECOUPLE core · decoy.js
 * Builds the decoy layer for a region using ONLY outside-derived environment stats.
 * It has no access to any image buffer, so original region pixels cannot influence it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./rng.js'));
  } else {
    root.Decouple = root.Decouple || {};
    Object.assign(root.Decouple, factory(root.Decouple));
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
  'use strict';

  function clamp255(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }
  function lum(r, g, b) { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function paletteOf(env) {
    return env && env.palette && env.palette.length ? env.palette : [[128, 128, 128], [158, 158, 158], [96, 96, 96]];
  }

  function colorNearMean(env, rng, jitter) {
    var pal = paletteOf(env);
    var best = pal[0], bd = Infinity;
    for (var i = 0; i < pal.length; i++) {
      var d = Math.abs(lum(pal[i][0], pal[i][1], pal[i][2]) - env.meanLum);
      if (d < bd) { bd = d; best = pal[i]; }
    }
    var j = jitter == null ? 8 : jitter;
    return [clamp255(Math.round(best[0] + rng.range(-j, j))),
            clamp255(Math.round(best[1] + rng.range(-j, j))),
            clamp255(Math.round(best[2] + rng.range(-j, j)))];
  }

  function pickPaletteColor(env, rng, jitter) {
    var pal = paletteOf(env);
    var c = rng.pick(pal);
    var j = jitter == null ? 12 : jitter;
    return [clamp255(Math.round(c[0] + rng.range(-j, j))),
            clamp255(Math.round(c[1] + rng.range(-j, j))),
            clamp255(Math.round(c[2] + rng.range(-j, j)))];
  }

  function fillAll(data, color) {
    for (var i = 0; i < data.length; i += 4) {
      data[i] = color[0]; data[i + 1] = color[1]; data[i + 2] = color[2]; data[i + 3] = 255;
    }
  }

  function fillRect(data, width, height, x, y, w, h, color) {
    var x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(width, x + w), y1 = Math.min(height, y + h);
    for (var yy = y0; yy < y1; yy++) {
      var row = yy * width * 4;
      for (var xx = x0; xx < x1; xx++) {
        var i = row + xx * 4;
        data[i] = color[0]; data[i + 1] = color[1]; data[i + 2] = color[2]; data[i + 3] = 255;
      }
    }
  }

  /* Align decoy brightness to the outside environment; contrast is pulled gently to
   * the environment's own contrast scale (with a floor so the decoy stays visible). */
  function alignLuminance(data, env, strength) {
    var n = data.length / 4;
    if (!n) return data;
    var sum = 0, i;
    for (i = 0; i < n; i++) sum += lum(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    var mean = sum / n, vsum = 0;
    for (i = 0; i < n; i++) { var d = lum(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) - mean; vsum += d * d; }
    var srcStd = Math.sqrt(vsum / n);
    var envStd = env.madLum != null ? env.madLum : (env.stdLum != null ? env.stdLum : 12);
    var envCon = env.meanContrast != null ? env.meanContrast : 6;
    var targetStd = clamp(envStd * 0.9 + envCon * 1.2 + 8, 14, 62);
    var scale = srcStd > 0.25 ? clamp(1 + (targetStd / srcStd - 1) * 0.55, 0.45, 1.6) : 1;
    var shift = (env.meanLum - mean) * (strength == null ? 0.85 : strength);
    for (i = 0; i < n; i++) {
      var k = i * 4;
      var y = lum(data[k], data[k + 1], data[k + 2]);
      var ny = mean + shift + (y - mean) * scale;
      var delta = ny - y;
      data[k] = clamp255(data[k] + delta);
      data[k + 1] = clamp255(data[k + 1] + delta);
      data[k + 2] = clamp255(data[k + 2] + delta);
      data[k + 3] = 255;
    }
    return data;
  }

  function generateBlocks(rect, env, rng) {
    var W = rect.w, H = rect.h;
    var data = new Uint8ClampedArray(W * H * 4);
    var bg = colorNearMean(env, rng, 5);
    fillAll(data, bg);
    var cell = clamp(Math.round(Math.min(W, H) / rng.int(4, 9)), 4, 22);
    var y = 0;
    while (y < H) {
      var rh = Math.max(2, Math.round(cell * rng.range(0.55, 1.5)));
      var x = 0;
      while (x < W) {
        var rw = Math.max(2, Math.round(cell * rng.range(0.55, 2.1)));
        if (rng.next() < 0.74) {
          var col = pickPaletteColor(env, rng, 10);
          var j = rng.range(-1, 1) * clamp((env.stdLum || 12) + 12, 12, 46);
          col = [clamp255(Math.round(col[0] + j)), clamp255(Math.round(col[1] + j)), clamp255(Math.round(col[2] + j))];
          fillRect(data, W, H, x, y, rw, rh, col);
        }
        x += rw;
      }
      y += rh;
    }
    return alignLuminance(data, env);
  }

  function buildGlyphLayout(rect, env, rng) {
    var W = rect.w, H = rect.h;
    var charset = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ#$%&@?<>/*+=-';
    var count = rng.int(3, 14);
    var glyphs = [];
    for (var i = 0; i < count; i++) {
      glyphs.push({
        char: charset.charAt(rng.int(0, charset.length - 1)),
        x: rng.range(-0.05 * W, 1.05 * W),
        y: rng.range(0.15 * H, 1.05 * H),
        size: Math.max(8, Math.round(H * rng.range(0.25, 1.0))),
        rot: rng.range(-0.9, 0.9),
        color: pickPaletteColor(env, rng, 16)
      });
    }
    return { background: colorNearMean(env, rng, 4), glyphs: glyphs };
  }

  function generateGlyphs(rect, env, rng, glyphRenderer) {
    if (typeof glyphRenderer !== 'function') throw new Error('glyph decoy requires a glyphRenderer');
    var layout = buildGlyphLayout(rect, env, rng);
    var data = glyphRenderer({
      width: rect.w, height: rect.h, background: layout.background, glyphs: layout.glyphs
    });
    if (!data || data.length !== rect.w * rect.h * 4) {
      throw new Error('glyphRenderer must return RGBA pixels of rect size');
    }
    return alignLuminance(data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data), env);
  }

  function generateTextureCollage(rect, env, rng, patches) {
    var W = rect.w, H = rect.h;
    var data = new Uint8ClampedArray(W * H * 4);
    fillAll(data, colorNearMean(env, rng, 4));
    if (!patches || !patches.length) return alignLuminance(generateBlocks(rect, env, rng), env);
    var y = 0, row = 0;
    while (y < H) {
      var p0 = rng.pick(patches);
      var tileH = p0.h;
      var x = 0;
      while (x < W) {
        var p = rng.pick(patches);
        var flipH = rng.next() < 0.5, flipV = rng.next() < 0.5;
        for (var sy = 0; sy < p.h; sy++) {
          var dy = y + sy; if (dy >= H) break;
          var srcY = flipV ? (p.h - 1 - sy) : sy;
          for (var sx = 0; sx < p.w; sx++) {
            var dx = x + sx; if (dx >= W) break;
            var srcX = flipH ? (p.w - 1 - sx) : sx;
            var si = (srcY * p.w + srcX) * 4;
            var di = (dy * W + dx) * 4;
            data[di] = p.data[si]; data[di + 1] = p.data[si + 1]; data[di + 2] = p.data[si + 2]; data[di + 3] = 255;
          }
        }
        x += p.w;
      }
      y += Math.max(1, tileH); row++;
      if (row > 10000) break;
    }
    return alignLuminance(data, env, 0.55);
  }

  function generateDecoy(opts) {
    var rect = opts.rect, env = opts.env, rng = opts.rng, type = opts.type || 'blocks';
    if (type === 'glyphs') return generateGlyphs(rect, env, rng, opts.glyphRenderer);
    if (type === 'texture') return generateTextureCollage(rect, env, rng, opts.patches);
    return generateBlocks(rect, env, rng);
  }

  return { generateDecoy: generateDecoy, alignLuminance: alignLuminance, buildGlyphLayout: buildGlyphLayout, luminance: lum };
});
