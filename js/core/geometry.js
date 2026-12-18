/* DECOUPLE core · geometry.js — rectangles, expansion, outside-row intervals. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Decouple = root.Decouple || {}; Object.assign(root.Decouple, factory()); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function normalizeRect(r) {
    var x1 = Math.round(r.x), y1 = Math.round(r.y);
    var x2 = Math.round(r.x + r.w), y2 = Math.round(r.y + r.h);
    var x = Math.min(x1, x2), y = Math.min(y1, y2);
    return { x: x, y: y, w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }

  function clampRect(r, width, height) {
    /* A rectangle with non-positive width/height is invalid input, NOT a flipped
     * rectangle. Returning a zero-area rect here prevents negative-size inputs
     * from being silently mirrored into a shifted, plausible-looking region. */
    if (!r || !(r.w > 0) || !(r.h > 0)) return { x: 0, y: 0, w: 0, h: 0 };
    var n = normalizeRect(r);
    var x0 = clamp(n.x, 0, width), y0 = clamp(n.y, 0, height);
    var x1 = clamp(n.x + n.w, 0, width), y1 = clamp(n.y + n.h, 0, height);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }

  function expandRect(r, margin, width, height) {
    var m = Math.max(0, Math.round(margin || 0));
    var n = normalizeRect(r);
    return clampRect({ x: n.x - m, y: n.y - m, w: n.w + m * 2, h: n.h + m * 2 }, width, height);
  }

  function isValidRect(r) { return !!r && r.w > 0 && r.h > 0; }

  function pointInRect(px, py, r) {
    return px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h;
  }

  function rectsIntersect(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function intersectArea(a, b) {
    var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    var h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  }

  /* Row y, segments [x0, x1) that lie OUTSIDE the union of all regions. */
  function outsideIntervals(y, regions, width) {
    var spans = [];
    for (var i = 0; i < regions.length; i++) {
      var r = regions[i];
      if (y >= r.y && y < r.y + r.h) {
        var a = Math.max(0, r.x), b = Math.min(width, r.x + r.w);
        if (b > a) spans.push([a, b]);
      }
    }
    spans.sort(function (p, q) { return p[0] - q[0]; });
    var out = [], cur = 0;
    for (var j = 0; j < spans.length; j++) {
      if (spans[j][0] > cur) out.push([cur, spans[j][0]]);
      if (spans[j][1] > cur) cur = spans[j][1];
    }
    if (cur < width) out.push([cur, width]);
    return out;
  }

  /* Exact union area by sweep over y-breakpoints (regions are few). */
  function regionsArea(regions) {
    var ys = [], i, k;
    for (i = 0; i < regions.length; i++) {
      ys.push(regions[i].y, regions[i].y + regions[i].h);
    }
    ys.sort(function (a, b) { return a - b; });
    var area = 0;
    for (k = 0; k + 1 < ys.length; k++) {
      var y0 = ys[k], y1 = ys[k + 1];
      if (y1 <= y0) continue;
      var spans = [];
      for (i = 0; i < regions.length; i++) {
        var r = regions[i];
        if (r.y <= y0 && r.y + r.h >= y1) spans.push([r.x, r.x + r.w]);
      }
      spans.sort(function (a, b) { return a[0] - b[0]; });
      var covered = 0, start = null, end = null;
      for (i = 0; i < spans.length; i++) {
        var s = spans[i][0], e = spans[i][1];
        if (start === null) { start = s; end = e; }
        else if (s <= end) { if (e > end) end = e; }
        else { covered += end - start; start = s; end = e; }
      }
      if (start !== null) covered += end - start;
      area += covered * (y1 - y0);
    }
    return area;
  }

  return {
    clamp: clamp, normalizeRect: normalizeRect, clampRect: clampRect, expandRect: expandRect,
    isValidRect: isValidRect, pointInRect: pointInRect, rectsIntersect: rectsIntersect,
    intersectArea: intersectArea, outsideIntervals: outsideIntervals, regionsArea: regionsArea
  };
});
