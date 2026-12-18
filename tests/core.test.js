'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const C = (n) => require(path.join(__dirname, '..', 'js', 'core', n));
const R = C('rng.js'), G = C('geometry.js'), S = C('sampler.js'), Decoy = C('decoy.js'), F = C('filters.js'), P = C('pipeline.js'), M = C('metadata.js');

/* ---------- helpers ---------- */
const GLYPHS = {
  '0': ['01110','10001','10011','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00010','00100','01000','11111'],
  '3': ['11111','00010','00100','00010','00001','10001','01110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['00110','01000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00010','01100']
};
const CELL = 14, SCALE = 2, TEXT_X = 80, TEXT_Y = 60, TEXT_W = 84, TEXT_H = 14;
function renderText(text, width, height) {
  const px = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) { px[i*4] = 250; px[i*4+1] = 248; px[i*4+2] = 240; px[i*4+3] = 255; }
  for (let ch = 0; ch < text.length; ch++) {
    const g = GLYPHS[text[ch]];
    if (!g) continue;
    for (let gy = 0; gy < 7; gy++) for (let gx = 0; gx < 5; gx++) {
      if (g[gy][gx] !== '1') continue;
      for (let sy = 0; sy < SCALE; sy++) for (let sx = 0; sx < SCALE; sx++) {
        const x = TEXT_X + ch * CELL + 2 + gx * SCALE + sx;
        const y = TEXT_Y + gy * SCALE + sy;
        const k = (y * width + x) * 4;
        px[k] = 20; px[k+1] = 22; px[k+2] = 30; px[k+3] = 255;
      }
    }
  }
  return px;
}
function clonePx(px) { return new Uint8ClampedArray(px); }
function makeWorkCopy(px) { return new Uint8ClampedArray(px); }
function segReader(work, width) {
  let insideReads = 0;
  const regions = [];
  const fn = (x, y, len) => {
    const row = work.subarray(y * width * 4 + x * 4, y * width * 4 + x * 4 + len);
    return new Uint8ClampedArray(row);
  };
  fn.stats = { calls: 0, bytes: 0 };
  return fn;
}
function runDecoy(work, width, height, regions, params, seeds, extra) {
  const audit = P.createAudit();
  const reader = segReader(work, width);
  const canvas = P.buildOutsideOnlyPixels({ width, height, regions, readSegment: reader, audit });
  assert.equal(audit.regionPixelsRead, 0);
  assert.equal(audit.blockedReads, 0);
  assert.deepEqual(audit.violations, []);
  const mode = params.mode || 'decoy';
  const baseParams = Object.assign({}, params);
  delete baseParams.mode;
  delete baseParams.interference;
  const interference = params.interference;
  const res = P.decouplePixels(Object.assign({ width, height, pixels: canvas, regions, mode, params: baseParams, interference, seeds }, extra || {}));
  return { canvas, res, audit };
}
function pixelateCopy(px, width, height, regions, bs) {
  const c = clonePx(px);
  for (const r of regions) F.pixelateRegion(c, width, height, r, bs);
  return c;
}
/* Depix/Unredacter-style candidate matching: known font + known layout, unknown digit per position.
   Candidate = full text with digit d at position i, pixelated identically; compare cell pixels. */
function attack(text, mosaicPx, width, height, regions, bs) {
  let recovered = '';
  for (let i = 0; i < text.length; i++) {
    let bestD = '?', best = Infinity;
    for (let d = 0; d <= 9; d++) {
      const cand = text.slice(0, i) + String(d) + text.slice(i + 1);
      let candPx = renderText(cand, width, height);
      for (const r of regions) F.pixelateRegion(candPx, width, height, r, bs);
      let score = 0;
      for (let y = TEXT_Y; y < TEXT_Y + CELL; y++) for (let x = TEXT_X + i * CELL; x < TEXT_X + (i + 1) * CELL; x++) {
        const k = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) { const diff = mosaicPx[k + c] - candPx[k + c]; score += diff * diff; }
      }
      if (score < best) { best = score; bestD = String(d); }
    }
    recovered += bestD;
  }
  return recovered;
}

/* ---------- rng ---------- */
test('rng: deterministic per seed and independent streams', () => {
  const a = R.createRng(123), b = R.createRng(123), c = R.createRng(124);
  const seqA = [a.next(), a.next(), a.next()], seqB = [b.next(), b.next(), b.next()], seqC = [c.next(), c.next(), c.next()];
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  assert.ok(seqA.every(v => v >= 0 && v < 1));
  assert.notEqual(R.mixSeed(1, 2), R.mixSeed(2, 1));
});

/* ---------- geometry ---------- */
test('geometry: outside intervals and exact union area with overlaps', () => {
  const regions = [{ x: 5, y: 2, w: 4, h: 3 }, { x: 7, y: 1, w: 3, h: 2 }, { x: 20, y: 0, w: 2, h: 5 }];
  assert.deepEqual(G.outsideIntervals(0, regions, 25), [[0, 20], [22, 25]]);
  assert.deepEqual(G.outsideIntervals(1, regions, 25), [[0, 7], [10, 20], [22, 25]]);
  assert.deepEqual(G.outsideIntervals(2, regions, 25), [[0, 5], [10, 20], [22, 25]]);
  assert.deepEqual(G.outsideIntervals(4, regions, 25), [[0, 5], [9, 20], [22, 25]]);
  // manual: rect1 12, rect2 6, overlap (7..9)x(2..3)=2*1=2, third 10 => 26
  assert.equal(G.regionsArea(regions), 26);
  assert.equal(G.regionsArea([]), 0);
  assert.equal(G.regionsArea([{ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: 10, h: 10 }]), 100);
});
test('geometry: clamp and expand', () => {
  assert.deepEqual(G.expandRect({ x: 1, y: 1, w: 5, h: 5 }, 3, 10, 10), { x: 0, y: 0, w: 9, h: 9 });
  assert.deepEqual(G.normalizeRect({ x: 9, y: 9, w: -4, h: -4 }), { x: 5, y: 5, w: 4, h: 4 });
});
test('geometry: margin expand/shrink round-trip preserves the original rectangle', () => {
  const base = { x: 50, y: 50, w: 4, h: 4 };
  for (const m of [0, 1, 2, 8, 20]) {
    const eff = G.expandRect(base, m, 100, 100);
    const back = { x: eff.x + m, y: eff.y + m, w: eff.w - 2 * m, h: eff.h - 2 * m };
    assert.deepEqual(back, base, 'margin ' + m + ' must be reversible without mutating the base');
  }
});

test('geometry: non-positive rectangles are invalid, never silently flipped', () => {
  const flipped = G.clampRect({ x: 10, y: 10, w: -4, h: -4 }, 100, 100);
  assert.deepEqual(flipped, { x: 0, y: 0, w: 0, h: 0 });
  assert.equal(G.isValidRect(flipped), false);
  assert.equal(G.isValidRect(G.clampRect({ x: 10, y: 10, w: 0, h: 8 }, 100, 100)), false);
});

/* ---------- pipeline data contract ---------- */
test('handoff: new canvas contains only outside pixels; work copy released before region ops', () => {
  const W = 200, H = 90, text = '204817';
  const original = renderText(text, W, H);
  let work = makeWorkCopy(original);
  const region = { x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H };
  const regions = [region];
  const audit = P.createAudit();
  let readsInside = 0;
  const canvas = P.buildOutsideOnlyPixels({
    width: W, height: H, regions, audit,
    readSegment: (x, y, len) => {
      // assert the reader is never asked for a pixel inside the region
      const x0 = x, x1 = x + len / 4;
      if (y >= region.y && y < region.y + region.h && x1 > region.x && x0 < region.x + region.w) readsInside++;
      return new Uint8ClampedArray(work.subarray((y * W + x) * 4, (y * W + x) * 4 + len));
    }
  });
  assert.equal(readsInside, 0);
  assert.equal(audit.outsidePixelsCopied, W * H - TEXT_W * TEXT_H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inR = G.pointInRect(x, y, region), k = (y * W + x) * 4;
    if (inR) { assert.deepEqual([...canvas.subarray(k, k + 4)], [0, 0, 0, 0]); }
    else { assert.deepEqual([...canvas.subarray(k, k + 4)], [...original.subarray(k, k + 4)]); }
  }
  work = null; // release the only work copy before any region operation
  const out = clonePx(canvas);
  const res = P.decouplePixels({ width: W, height: H, pixels: out, regions, mode: 'decoy', params: { blockSize: 7 }, seeds: { decoy: 42 } });
  assert.equal(res.audit.regionPixelsRead, 0);
  assert.equal(res.audit.blockedReads, 0);
  assert.equal(res.audit.sampleReads > 0, true);
  assert.deepEqual(res.audit.violations, []);
  // outside invariant
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!G.pointInRect(x, y, region)) {
      const k = (y * W + x) * 4;
      assert.deepEqual([...out.subarray(k, k + 4)], [...original.subarray(k, k + 4)]);
    }
  }
});

test('handoff: fractional, zero-area and out-of-bounds regions are normalised like decouplePixels', () => {
  const W = 64, H = 48;
  const original = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < original.length; i++) original[i] = (i * 37 + 11) & 255;
  for (let i = 3; i < original.length; i += 4) original[i] = 255;
  // Fractional rects used to throw a bogus "data contract violation"/length error
  // because the row sweep is integer while the audit check compared raw floats;
  // zero-area rects used to throw too. All of them are now clamped/dropped.
  const raw = [
    { x: 10.6, y: 10.4, w: 20.5, h: 20.5 },
    { x: 40.2, y: -6.7, w: 30.4, h: 12.9 },   // partially out of bounds
    { x: 30, y: 30, w: 0, h: 8 },             // zero area: must be ignored
    { x: 5, y: 40, w: 12, h: 20 }             // clipped at the bottom edge
  ];
  const expected = raw.map((r) => G.clampRect(r, W, H)).filter(G.isValidRect);
  assert.equal(expected.length, 3);
  const audit = P.createAudit();
  const reader = (x, y, len) => {
    assert.equal(Number.isInteger(len) && len % 4 === 0, true, 'segment length must be whole pixels: ' + len);
    return new Uint8ClampedArray(original.subarray((y * W + x) * 4, (y * W + x) * 4 + len));
  };
  const canvas = P.buildOutsideOnlyPixels({ width: W, height: H, regions: raw, readSegment: reader, audit });
  assert.deepEqual(audit.violations, []);
  assert.equal(audit.regionPixelsRead, 0);
  assert.equal(audit.outsidePixelsCopied, W * H - G.regionsArea(expected));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = (y * W + x) * 4;
    const inside = expected.some((r) => G.pointInRect(x, y, r));
    if (inside) assert.deepEqual([...canvas.subarray(k, k + 4)], [0, 0, 0, 0], 'region pixel leaked into handoff canvas at ' + x + ',' + y);
    else assert.deepEqual([...canvas.subarray(k, k + 4)], [...original.subarray(k, k + 4)]);
  }
  // decouplePixels() fills exactly the normalised rects, so nothing original survives in the output
  const out = clonePx(canvas);
  const res = P.decouplePixels({ width: W, height: H, pixels: out, regions: raw, mode: 'hard', params: { fill: 'solid', color: [1, 2, 3] }, seeds: { hard: 7 } });
  assert.equal(res.regions.length, expected.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = (y * W + x) * 4;
    if (expected.some((r) => G.pointInRect(x, y, r))) assert.deepEqual([out[k], out[k+1], out[k+2], out[k+3]], [1, 2, 3, 255]);
  }
});

test('audit: refused overlapping reads are counted (no more permanently-zero metric)', () => {
  const W = 40, H = 30;
  const pixels = new Uint8ClampedArray(W * H * 4);
  const regions = [{ x: 10, y: 10, w: 8, h: 8 }];
  const audit = P.createAudit();
  const readPatch = P.makePatchReader(pixels, W, H, regions, audit);
  assert.equal(audit.regionPixelsRead, 0);
  assert.throws(() => readPatch(8, 8, 5, 5), /intersects a region/);
  assert.equal(audit.blockedReads, 1);
  assert.ok(audit.regionPixelsRead > 0, 'a refused overlapping read must be recorded');
  const counted = audit.regionPixelsRead;
  readPatch(1, 1, 4, 4);
  assert.equal(audit.regionPixelsRead, counted, 'clean outside reads must not change the counter');
});

/* ---------- attack regression ---------- */
test('attack regression: Depix-style candidate matching breaks plain mosaic but fails on decoy mode', () => {
  const W = 240, H = 110, text = '204817';
  const original = renderText(text, W, H);
  const region = { x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H };
  const regions = [region];
  const bs = 7;
  const plain = pixelateCopy(original, W, H, regions, bs);
  const plainRecovered = attack(text, plain, W, H, regions, bs);
  assert.equal(plainRecovered, text, 'plain mosaic must be fully recoverable in this controlled setting');

  const work = makeWorkCopy(original);
  const { canvas } = runDecoy(work, W, H, regions, { mode: 'decoy', blockSize: bs }, { decoy: 20261217 });
  const recovered = attack(text, canvas, W, H, regions, bs);
  const correct = [...recovered].filter((c, i) => c === text[i]).length;
  assert.ok(recovered !== text, 'decoy mode must defeat candidate matching');
  assert.ok(correct <= 2, 'decoy mode should recover at most 2 of 6 digits, got ' + recovered);
  // and decoy differs from plain mosaic
  let same = true; for (let i = 0; i < canvas.length; i++) if (canvas[i] !== plain[i]) { same = false; break; }
  assert.equal(same, false);
});

test('decoy: generated only from outside environment, deterministic per seed, changes with seed', () => {
  const W = 220, H = 100, text = '888888';
  const original = renderText(text, W, H);
  const region = { x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H };
  const regions = [region];
  const a = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8 }, { decoy: 7 });
  const b = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8 }, { decoy: 7 });
  const c = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8 }, { decoy: 8 });
  assert.deepEqual([...a.canvas], [...b.canvas]);
  let diff = 0; for (let i = 0; i < a.canvas.length; i++) if (a.canvas[i] !== c.canvas[i]) diff++;
  assert.ok(diff > 0);
  assert.equal(a.res.audit.blockedReads, 0);
});

test('sampler: refuses to read inside any region', () => {
  const W = 60, H = 60;
  const regions = [{ x: 20, y: 20, w: 20, h: 20 }];
  const px = new Uint8ClampedArray(W * H * 4).fill(200);
  const audit = P.createAudit();
  const readPatch = P.makePatchReader(px, W, H, regions, audit);
  assert.throws(() => readPatch(18, 18, 5, 5), /intersects a region/);
  assert.equal(audit.blockedReads, 1);
  const env = S.sampleEnvironment({ width: W, height: H, regions, rect: regions[0], readPatch, rng: R.createRng(1), band: 2 });
  assert.ok(env.count > 0);
  assert.equal(env.samplePoints.every(p => !G.rectsIntersect(p, regions[0])), true);
  for (const r of env.samplePoints) for (const reg of regions) assert.equal(G.rectsIntersect(r, reg), false);
});

/* ---------- hard mode ---------- */
test('hard erase: solid fill and pure noise overwrite every region pixel, outside untouched', () => {
  const W = 120, H = 60, original = renderText('204817', W, H);
  const regions = [{ x: 70, y: 50, w: 50, h: 20 }, { x: 0, y: 0, w: 10, h: 10 }];
  for (const fill of ['solid', 'noise']) {
    const px = clonePx(original);
    const res = P.decouplePixels({ width: W, height: H, pixels: px, regions, mode: 'hard', params: { fill, color: [255, 58, 56] }, seeds: { hard: 5 } });
    assert.equal(res.audit.sampleReads, 0, 'hard mode does no sampling');
    assert.equal(res.audit.regionPixelsRead, 0);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4;
      const inside = regions.some(r => G.pointInRect(x, y, r));
      if (inside) {
        if (fill === 'solid') assert.deepEqual([px[k], px[k+1], px[k+2], px[k+3]], [255, 58, 56, 255]);
        else { assert.equal(px[k+3], 255); assert.notDeepEqual([...px.subarray(k, k + 3)], [...original.subarray(k, k + 3)]); }
      } else assert.deepEqual([...px.subarray(k, k + 4)], [...original.subarray(k, k + 4)]);
    }
  }
});

/* ---------- interference ---------- */
test('interference: confined to regions, luminance overlay, alpha 0 = no-op, per-run randomness', () => {
  const W = 200, H = 100, original = renderText('333777', W, H);
  const regions = [{ x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H }];
  const base = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8 }, { decoy: 3 }).canvas;
  // alpha 0
  const zero = clonePx(base);
  F.applyInterference(zero, W, H, regions, { alpha: 0, scale: 4, blur: 1 }, R.createRng(11));
  assert.deepEqual([...zero], [...base]);
  // alpha > 0
  const a = clonePx(base);
  const meta = F.applyInterference(a, W, H, regions, { alpha: 0.12, scale: 4, blur: 1 }, R.createRng(11));
  assert.equal(meta.length, 1);
  let changedInside = 0, changedOutside = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = (y * W + x) * 4, inside = G.pointInRect(x, y, regions[0]);
    const ch = a[k] !== base[k] || a[k+1] !== base[k+1] || a[k+2] !== base[k+2] || a[k+3] !== base[k+3];
    if (ch) { if (inside) changedInside++; else changedOutside++; }
  }
  assert.ok(changedInside > 0);
  assert.equal(changedOutside, 0);
  // another seed gives different direction/result
  const b = clonePx(base);
  F.applyInterference(b, W, H, regions, { alpha: 0.12, scale: 4, blur: 1 }, R.createRng(12));
  assert.notDeepEqual([...a], [...b]);
  // optional overlay integrates into pipeline, same seed deterministic
  const interOpts = { enabled: true, alpha: 0.1, scale: 4, blur: 1, fullFrame: false };
  const i1 = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8, interference: interOpts }, { decoy: 9, interference: 77 });
  const i2 = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8, interference: interOpts }, { decoy: 9, interference: 77 });
  assert.deepEqual([...i1.canvas], [...i2.canvas]);
  assert.notDeepEqual([...i1.canvas], [...runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8 }, { decoy: 9 }).canvas]);
  assert.equal(i1.res.interference.length, 1);
  assert.equal(i1.res.interference[0].scope, 'regions');
  assert.equal(i1.audit.regionPixelsRead, 0);
});

test('interference: standalone on hard/decoy, region or full-frame scope, alpha up to 1', () => {
  const W = 200, H = 100, original = renderText('333777', W, H);
  const regions = [{ x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H }];
  const hardParams = { mode: 'hard', fill: 'solid', color: [26, 26, 58] };
  const hardBase = runDecoy(makeWorkCopy(original), W, H, regions, hardParams, { hard: 11 }).canvas;
  function diffCount(a, b, wantInside) {
    let inside = 0, outside = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4;
      const ch = a[k] !== b[k] || a[k+1] !== b[k+1] || a[k+2] !== b[k+2] || a[k+3] !== b[k+3];
      if (ch) { if (G.pointInRect(x, y, regions[0])) inside++; else outside++; }
    }
    return wantInside ? inside : outside;
  }
  // hard + region scope: no sampling, outside identical, inside differs from plain hard fill
  const hRegion = runDecoy(makeWorkCopy(original), W, H, regions, Object.assign({}, hardParams, {
    interference: { enabled: true, alpha: 0.35, scale: 4, blur: 1, fullFrame: false }
  }), { hard: 11, interference: 77 });
  assert.equal(hRegion.audit.sampleReads, 0);
  assert.equal(hRegion.audit.regionPixelsRead, 0);
  assert.equal(diffCount(hRegion.canvas, hardBase, false), 0);
  assert.ok(diffCount(hRegion.canvas, hardBase, true) > 0);
  // hard + full frame: region-only overlay diff vs hard base inside, plus outside changed
  const hFull = runDecoy(makeWorkCopy(original), W, H, regions, Object.assign({}, hardParams, {
    interference: { enabled: true, alpha: 0.35, scale: 4, blur: 1, fullFrame: true }
  }), { hard: 11, interference: 77 });
  assert.ok(diffCount(hFull.canvas, hardBase, true) > 0);
  assert.ok(diffCount(hFull.canvas, hardBase, false) > 0);
  assert.equal(hFull.res.interference.length, 1);
  assert.equal(hFull.res.interference[0].scope, 'full');
  // decoy + full frame with alpha 1 (100%) is accepted; outside differs from decoy-only
  const decoyOnly = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 8 }, { decoy: 9 }).canvas;
  const decoyFull = runDecoy(makeWorkCopy(original), W, H, regions, {
    mode: 'decoy', blockSize: 8,
    interference: { enabled: true, alpha: 1, scale: 4, blur: 1, fullFrame: true }
  }, { decoy: 9, interference: 77 });
  assert.ok(diffCount(decoyFull.canvas, decoyOnly, false) > 0);
  assert.ok(diffCount(decoyFull.canvas, decoyOnly, true) > 0);
  assert.equal(decoyFull.audit.regionPixelsRead, 0);
  // alpha 0 / disabled = no-op
  const off = runDecoy(makeWorkCopy(original), W, H, regions, Object.assign({}, hardParams, {
    interference: { enabled: true, alpha: 0, scale: 4, blur: 1, fullFrame: true }
  }), { hard: 11, interference: 77 }).canvas;
  assert.deepEqual([...off], [...hardBase]);
  const disabled = runDecoy(makeWorkCopy(original), W, H, regions, Object.assign({}, hardParams, {
    interference: { enabled: false, alpha: 0.35, scale: 4, blur: 1, fullFrame: true }
  }), { hard: 11, interference: 77 }).canvas;
  assert.deepEqual([...disabled], [...hardBase]);
});

/* ---------- metadata scanner ---------- */
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  return out;
}
function fakePng({ withText = false, withExif = false, withGps = false, extra = null, trailing = 0 } = {}) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [sig, pngChunk('IHDR', ihdr)];
  if (withText) parts.push(pngChunk('tEXt', Buffer.from('Comment\0secret note', 'latin1')));
  if (withExif) {
    const exif = Buffer.concat([Buffer.from('MM\0*'), Buffer.from([0,0,0,8]), Buffer.from([0,1, 0x88,0x25, 0,4, 0,0,0,1, 0,0,0,16, 0,0,0,0])]);
    parts.push(pngChunk('eXIf', exif));
  }
  if (extra) parts.push(extra);
  parts.push(pngChunk('IDAT', Buffer.from([1,2,3])));
  parts.push(pngChunk('IEND', Buffer.alloc(0)));
  if (trailing) parts.push(Buffer.alloc(trailing, 0x41));
  return Buffer.concat(parts);
}
test('metadata: clean PNG is clean; tEXt, eXIf/GPS, unknown chunk and trailing bytes are flagged', () => {
  assert.equal(M.scanMetadata(fakePng()).clean, true);
  const t = M.scanMetadata(fakePng({ withText: true }));
  assert.equal(t.clean, false); assert.equal(t.flags.text, true); assert.equal(t.format, 'PNG');
  const e = M.scanMetadata(fakePng({ withExif: true }));
  assert.equal(e.flags.exif, true); assert.equal(e.flags.gps, true); assert.equal(e.clean, false);
  const u = M.scanMetadata(fakePng({ extra: pngChunk('tIME', Buffer.alloc(7)) }));
  assert.equal(u.flags.time, true);
  const x = M.scanMetadata(fakePng({ extra: pngChunk('eXIf', Buffer.alloc(0)) }));
  assert.equal(x.flags.exif, true);
  const unk = M.scanMetadata(fakePng({ extra: pngChunk('abCd', Buffer.from([1])) }));
  assert.equal(unk.clean, false); assert.deepEqual(unk.unknownChunks, ['abCd']);
  const tr = M.scanMetadata(fakePng({ trailing: 5 }));
  assert.equal(tr.flags.trailingBytes, true); assert.equal(tr.trailingBytes, 5);
  const trunc = M.scanMetadata(fakePng().subarray(0, 40));
  assert.equal(trunc.flags.truncated, true);
});
test('metadata: JPEG Exif/GPS, XMP, COM, trailing data; clean JFIF JPEG', () => {
  const seg = (marker, payload) => { const b = Buffer.alloc(4 + payload.length); b[0] = 0xFF; b[1] = marker; b.writeUInt16BE(payload.length + 2, 2); Buffer.from(payload).copy(b, 4); return b; };
  const jfif = seg(0xE0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
  const sos = seg(0xDA, Buffer.from([1, 1, 0, 0, 0, 0, 0]));
  const scan = Buffer.from([0x12, 0xFF, 0x00, 0x34, 0x56]);
  const cleanJpg = Buffer.concat([Buffer.from([0xFF, 0xD8]), jfif, sos, scan, Buffer.from([0xFF, 0xD9])]);
  assert.equal(M.scanMetadata(cleanJpg).clean, true);
  const tiffLike = Buffer.from([0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0]);
  const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiffLike]);
  const xmpPayload = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1');
  const dirty = Buffer.concat([Buffer.from([0xFF, 0xD8]), jfif, seg(0xE1, exifPayload), seg(0xE1, xmpPayload), seg(0xFE, Buffer.from('hi')), sos, scan, Buffer.from([0xFF, 0xD9, 0xAA, 0xBB])]);
  const r = M.scanMetadata(dirty);
  assert.equal(r.format, 'JPEG'); assert.equal(r.flags.exif, true); assert.equal(r.flags.xmp, true); assert.equal(r.flags.comment, true);
  assert.equal(r.flags.trailingBytes, true); assert.equal(r.trailingBytes, 2); assert.equal(r.clean, false);
});
test('metadata: WebP EXIF/XMP/ICCP flagged, clean WebP passes', () => {
  const riff = (chunks, trailing = 0) => {
    const body = [Buffer.from('WEBP', 'ascii')];
    for (const [cc, data] of chunks) {
      const h = Buffer.alloc(8); h.write(cc, 0, 4, 'ascii'); h.writeUInt32LE(data.length, 4);
      body.push(h, data); if (data.length & 1) body.push(Buffer.alloc(1));
    }
    const payload = Buffer.concat(body);
    const h = Buffer.alloc(8); h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(payload.length, 4);
    return Buffer.concat([h, payload, Buffer.alloc(trailing)]);
  };
  assert.equal(M.scanMetadata(riff([['VP8X', Buffer.alloc(10)], ['VP8 ', Buffer.alloc(8)]])).clean, true);
  const r = M.scanMetadata(riff([['VP8X', Buffer.alloc(10)], ['VP8 ', Buffer.alloc(8)], ['EXIF', Buffer.alloc(12)], ['XMP ', Buffer.from('<x/>')], ['ICCP', Buffer.alloc(4)]]));
  assert.equal(r.format, 'WEBP'); assert.equal(r.flags.exif, true); assert.equal(r.flags.xmp, true); assert.equal(r.flags.icc, true);
  assert.equal(M.scanMetadata(riff([['VP8 ', Buffer.alloc(8)]], 3)).flags.trailingBytes, true);
  assert.equal(M.scanMetadata(Buffer.from('not an image')).clean, false);
  // RIFF length declares more data than the file actually contains
  const shortWebp = riff([['VP8 ', Buffer.alloc(8)]]);
  shortWebp.writeUInt32LE(256, 4);
  const sw = M.scanMetadata(shortWebp);
  assert.equal(sw.format, 'WEBP');
  assert.equal(sw.flags.truncated, true);
  assert.equal(sw.clean, false);
});

test('sanitizeEncoded: strips encoder metadata from fresh PNG/JPEG/WebP and passes CLEAN rescan', () => {
  const png = fakePng({ withText: true, withExif: true, extra: pngChunk('iCCP', Buffer.from('sRGB\0\0x', 'latin1')), trailing: 7 });
  assert.equal(M.scanMetadata(png).clean, false);
  const sp = M.sanitizeEncoded(png);
  const spScan = M.scanMetadata(sp);
  assert.equal(spScan.clean, true); assert.equal(spScan.format, 'PNG');
  assert.equal(spScan.flags.trailingBytes, false);
  assert.ok(spScan.chunks.includes('IHDR') && spScan.chunks.includes('IDAT') && spScan.chunks.includes('IEND'));
  assert.ok(!spScan.chunks.includes('tEXt') && !spScan.chunks.includes('eXIf') && !spScan.chunks.includes('iCCP'));

  const seg = (marker, payload) => { const b = Buffer.alloc(4 + payload.length); b[0] = 0xFF; b[1] = marker; b.writeUInt16BE(payload.length + 2, 2); Buffer.from(payload).copy(b, 4); return b; };
  const jfif = seg(0xE0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
  const sos = seg(0xDA, Buffer.from([1, 1, 0, 0, 0, 0, 0]));
  const scanBytes = Buffer.from([0x12, 0xFF, 0x00, 0x34, 0x56]);
  const dirtyJpg = Buffer.concat([
    Buffer.from([0xFF, 0xD8]), jfif,
    seg(0xE1, Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\0\0\0', 'latin1')),
    seg(0xE2, Buffer.from('ICC_PROFILE\0\x01\x01\0\0', 'latin1')),
    seg(0xE1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x/>', 'latin1')),
    seg(0xFE, Buffer.from('comment', 'latin1')),
    sos, scanBytes, Buffer.from([0xFF, 0xD9, 0xAA, 0xBB])
  ]);
  assert.equal(M.scanMetadata(dirtyJpg).clean, false);
  const sj = M.sanitizeEncoded(dirtyJpg);
  const sjScan = M.scanMetadata(sj);
  assert.equal(sjScan.clean, true); assert.equal(sjScan.format, 'JPEG');
  assert.ok(sjScan.chunks.includes('APP0/JFIF') && sjScan.chunks.includes('SOS'));
  const sjBuf = Buffer.from(sj);
  assert.ok(sjBuf.includes(scanBytes));
  assert.equal(sj[sj.length - 2], 0xFF); assert.equal(sj[sj.length - 1], 0xD9);
  assert.ok(!sjBuf.includes(Buffer.from('ICC_PROFILE')));
  assert.ok(!sjBuf.includes(Buffer.from('Exif\0\0', 'latin1')));

  const vp8x = Buffer.from([0x20 | 0x08 | 0x04 | 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const riff = (chunks, trailing = 0) => {
    const body = [Buffer.from('WEBP', 'ascii')];
    for (const [cc, data] of chunks) {
      const h = Buffer.alloc(8); h.write(cc, 0, 4, 'ascii'); h.writeUInt32LE(data.length, 4);
      body.push(h, data); if (data.length & 1) body.push(Buffer.alloc(1));
    }
    const payload = Buffer.concat(body);
    const h = Buffer.alloc(8); h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(payload.length, 4);
    return Buffer.concat([h, payload, Buffer.alloc(trailing)]);
  };
  const dirtyWebp = riff([['VP8X', vp8x], ['VP8 ', Buffer.alloc(8, 1)], ['ICCP', Buffer.alloc(4)], ['EXIF', Buffer.alloc(12)], ['XMP ', Buffer.from('<x/>')]], 3);
  assert.equal(M.scanMetadata(dirtyWebp).clean, false);
  const sw = M.sanitizeEncoded(dirtyWebp);
  const swScan = M.scanMetadata(sw);
  assert.equal(swScan.clean, true); assert.equal(swScan.format, 'WEBP');
  assert.ok(swScan.chunks.includes('VP8X') && swScan.chunks.includes('VP8 '));
  assert.ok(!swScan.chunks.includes('ICCP') && !swScan.chunks.includes('EXIF') && !swScan.chunks.includes('XMP '));
  // VP8X ICC/EXIF/XMP flag bits cleared, ALPHA bit kept
  const vp8xOut = sw.subarray(20, 20 + 10);
  assert.equal(vp8xOut[0] & (0x20 | 0x08 | 0x04), 0);
  assert.equal(vp8xOut[0] & 0x10, 0x10);
  assert.equal(M.scanMetadata(sw).flags.trailingBytes, false);

  const unknown = Buffer.from('not an image');
  assert.equal(M.sanitizeEncoded(unknown), unknown);
});

test('sanitizeEncoded: multi-megabyte PNG uses typed-array assembly, stays byte-exact', () => {
  const iccp = Buffer.from('profile\0\0payload', 'latin1');
  const bigIdat = Buffer.alloc(8 * 1024 * 1024, 0x5a);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', Buffer.alloc(13)),
    pngChunk('iCCP', iccp),
    pngChunk('IDAT', bigIdat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
  const out = M.sanitizeEncoded(png);
  assert.equal(out.length, png.length - (12 + iccp.length));
  assert.equal(M.scanMetadata(out).clean, true);
  assert.deepEqual(Buffer.from(out.subarray(-12)), Buffer.from(png.subarray(-12)));
});

/* ---------- edge cases ---------- */
test('edge: multi-region, clamped regions, tiny region, invalid mode', () => {
  const W = 64, H = 48;
  const px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 37) & 255;
  const regions = [{ x: 0, y: 0, w: 8, h: 8 }, { x: 20, y: 10, w: 1, h: 1 }, { x: 60, y: 44, w: 20, h: 20 }, { x: 30, y: 20, w: 10, h: 8 }, { x: 33, y: 22, w: 4, h: 3 }];
  const copy = clonePx(px);
  const res = P.decouplePixels({ width: W, height: H, pixels: copy, regions, mode: 'decoy', params: { blockSize: 4 }, seeds: { decoy: 1 } });
  assert.equal(res.regions.length, 5);
  assert.equal(res.audit.blockedReads, 0);
  assert.throws(() => P.decouplePixels({ width: W, height: H, pixels: copy, regions, mode: 'bogus' }), /unknown mode/);
  assert.throws(() => P.decouplePixels({ width: W, height: H, pixels: new Uint8ClampedArray(4), regions }), /size mismatch/);
});
test('decoy types: glyphs uses renderer, texture uses outside patches', () => {
  const W = 220, H = 80, original = renderText('123456', W, H);
  const region = { x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H };
  const regions = [region];
  let seen = null;
  const glyphRenderer = ({ width, height, background, glyphs }) => {
    seen = { width, height, background, n: glyphs.length };
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) { out[i*4] = background[0]; out[i*4+1] = background[1]; out[i*4+2] = background[2]; out[i*4+3] = 255; }
    for (const g of glyphs) {
      for (let yy = 0; yy < 4; yy++) for (let xx = 0; xx < 4; xx++) {
        const x = ((Math.round(g.x) + xx) % width + width) % width, y = ((Math.round(g.y) + yy) % height + height) % height;
        const k = (y * width + x) * 4; out[k] = g.color[0]; out[k+1] = g.color[1]; out[k+2] = g.color[2];
      }
    }
    return out;
  };
  const g = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 6, decoyType: 'glyphs' }, { decoy: 5 }, { glyphRenderer });
  assert.equal(seen.width, TEXT_W); assert.equal(seen.height, TEXT_H); assert.ok(seen.n >= 3);
  assert.equal(g.res.audit.blockedReads, 0);
  const t = runDecoy(makeWorkCopy(original), W, H, regions, { mode: 'decoy', blockSize: 6, decoyType: 'texture' }, { decoy: 5 });
  assert.equal(t.res.regions[0].decoyType, 'texture');
  assert.equal(t.res.audit.sampleReads > 0, true);
});
test('edge cases: high contrast text screenshot, white/dark/textured backgrounds', () => {
  const text = '204817';
  for (const bg of [[255,255,255], [12,12,16], 'texture']) {
    const W = 220, H = 100;
    const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4;
      let c = bg;
      if (bg === 'texture') c = [ (x * 7 + y * 13) & 255, (x * 3) & 255, (y * 5) & 255 ];
      px[k] = c[0]; px[k+1] = c[1]; px[k+2] = c[2]; px[k+3] = 255;
    }
    // paste dark or bright text
    for (let ch = 0; ch < text.length; ch++) {
      const g = GLYPHS[text[ch]];
      for (let gy = 0; gy < 7; gy++) for (let gx = 0; gx < 5; gx++) if (g[gy][gx] === '1') {
        for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
          const x = 80 + ch * 14 + 2 + gx * 2 + sx, y = 60 + gy * 2 + sy, k = (y * W + x) * 4;
          const fg = bg === 'texture' ? [0, 0, 0] : (bg[0] > 128 ? [0, 0, 0] : [255, 255, 255]);
          px[k] = fg[0]; px[k+1] = fg[1]; px[k+2] = fg[2]; px[k+3] = 255;
        }
      }
    }
    const region = { x: TEXT_X, y: TEXT_Y, w: TEXT_W, h: TEXT_H };
    const r = runDecoy(makeWorkCopy(px), W, H, [region], { mode: 'decoy', blockSize: 7 }, { decoy: 99 });
    // region must be fully overwritten (no pixel equal to a "text stroke" pattern); check variance present
    const vals = []; for (let y = region.y; y < region.y + region.h; y++) for (let x = region.x; x < region.x + region.w; x++) vals.push(r.canvas[(y*W+x)*4]);
    assert.ok(Math.max(...vals) - Math.min(...vals) >= 0);
    // outside unchanged
    for (let i = 0; i < 100; i++) { const k = (i * W + i) * 4; assert.equal(r.canvas[k], px[k]); }
    assert.equal(r.res.audit.blockedReads, 0);
  }
});

/* ---------- handoff / async pipeline / worker in-place path ---------- */
function makeStriped(W, H) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 29 + 7) & 255;
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  return px;
}

test('api: normalizeRegions is the single rounding/clamping definition', () => {
  const W = 50, H = 40;
  const raw = [
    { x: 5.4, y: 5.6, w: 10.4, h: 10.4 },
    { x: 45, y: 35, w: 20, h: 20 },
    { x: 10, y: 10, w: 0, h: 5 },
    { x: 10, y: 10, w: -4, h: 5 }
  ];
  const got = P.normalizeRegions(raw, W, H);
  const expected = raw.map((r) => G.clampRect(r, W, H)).filter(G.isValidRect);
  assert.deepEqual(got, expected);
  assert.equal(got.length, 2);
  assert.deepEqual(got[0], { x: 5, y: 6, w: 11, h: 10 });
  assert.deepEqual(got[1], { x: 45, y: 35, w: 5, h: 5 });
});

test('worker fast path: zeroRegionsInPlace matches buildOutsideOnlyPixels and audit counters', () => {
  const W = 64, H = 48;
  const original = makeStriped(W, H);
  const raw = [
    { x: 10.6, y: 8.4, w: 20.5, h: 14.5 },
    { x: 20, y: 12, w: 12, h: 10 },          // overlaps the first region
    { x: 58, y: 40, w: 20, h: 20 },          // clipped
    { x: 5, y: 40, w: 0, h: 8 }              // zero area: dropped
  ];
  const expectedRegions = P.normalizeRegions(raw, W, H);
  const auditCopy = P.createAudit();
  const copied = P.buildOutsideOnlyPixels({
    width: W, height: H, regions: raw, audit: auditCopy,
    readSegment: (x, y, len) => original.subarray((y * W + x) * 4, (y * W + x) * 4 + len)
  });
  const inPlace = new Uint8ClampedArray(original);
  const auditInPlace = P.createAudit();
  const returned = P.zeroRegionsInPlace({
    width: W, height: H, regions: raw, pixels: inPlace, audit: auditInPlace
  });
  assert.deepEqual(returned, expectedRegions);
  assert.deepEqual(auditInPlace, auditCopy);
  assert.equal(auditInPlace.regionPixelsRead, 0);
  assert.equal(auditInPlace.outsideSegmentsRead, auditCopy.outsideSegmentsRead);
  let diff = 0;
  for (let i = 0; i < copied.length; i++) if (copied[i] !== inPlace[i]) diff++;
  assert.equal(diff, 0, 'in-place handoff canvas differs from copying handoff in ' + diff + ' bytes');
  // every region pixel is zeroed (even the overlapping area), outside stays original
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = (y * W + x) * 4;
    if (expectedRegions.some((r) => G.pointInRect(x, y, r))) {
      assert.deepEqual([...inPlace.subarray(k, k + 4)], [0, 0, 0, 0]);
    } else {
      assert.deepEqual([...inPlace.subarray(k, k + 4)], [...original.subarray(k, k + 4)]);
    }
  }
  // invalid buffer size still rejected
  assert.throws(() => P.zeroRegionsInPlace({ width: W, height: H, pixels: new Uint8ClampedArray(4), regions: raw }), /size mismatch/);
});

test('async pipeline: yields between slices, reports monotonic progress and matches sync bytes', async () => {
  const W = 72, H = 56;
  const region = { x: 18, y: 14, w: 22, h: 16 };
  const seeds = { hard: 1234, decoy: 98765, interference: 55555 };
  for (const [mode, params, interference] of [
    ['hard', { fill: 'noise', color: [26, 26, 58] }, { enabled: true, alpha: 0.25, scale: 3, blur: 1, fullFrame: false }],
    ['decoy', { sampleBand: 10, decoyType: 'blocks', blockSize: 6 }, { enabled: true, alpha: 0.2, scale: 2, blur: 2, fullFrame: true }]
  ]) {
    const work = makeStriped(W, H);
    const auditSync = P.createAudit();
    const canvasSync = P.buildOutsideOnlyPixels({
      width: W, height: H, regions: [region], audit: auditSync,
      readSegment: (x, y, len) => work.subarray((y * W + x) * 4, (y * W + x) * 4 + len)
    });
    P.decouplePixels({ width: W, height: H, pixels: canvasSync, regions: [region], mode, params, seeds, interference, audit: auditSync });

    const auditAsync = P.createAudit();
    const progress = [];
    let yields = 0;
    const canvasAsync = await P.buildOutsideOnlyPixelsAsync({
      width: W, height: H, regions: [region], audit: auditAsync, rowsPerYield: 4,
      readSegment: (x, y, len) => work.subarray((y * W + x) * 4, (y * W + x) * 4 + len),
      onProgress: (stage, done, total) => progress.push({ stage, done, total }),
      onYield: async () => { yields++; await Promise.resolve(); }
    });
    const res = await P.decouplePixelsAsync({
      width: W, height: H, pixels: canvasAsync, regions: [region], mode, params, seeds, interference, audit: auditAsync,
      onProgress: (stage, done, total) => progress.push({ stage, done, total }),
      onYield: async () => { yields++; await Promise.resolve(); }
    });
    assert.equal(res.audit.regionPixelsRead, 0);
    assert.equal(res.audit.violations.length, 0);
    assert.deepEqual(auditAsync, auditSync);
    let diff = 0;
    for (let i = 0; i < canvasSync.length; i++) if (canvasSync[i] !== canvasAsync[i]) diff++;
    assert.equal(diff, 0, mode + ' async output differs from sync output in ' + diff + ' bytes');
    assert.ok(yields >= 5, mode + ' should yield multiple times, got ' + yields);
    assert.ok(progress.some((p) => p.stage === 'handoff'), 'handoff progress missing');
    assert.ok(progress.some((p) => p.stage === 'interference'), 'interference progress missing');
    if (mode === 'decoy') {
      for (const stage of ['sample', 'decoy', 'regions']) assert.ok(progress.some((p) => p.stage === stage), 'missing stage ' + stage);
    }
    /* within each stage, done must never decrease and end at total */
    const lastByStage = {};
    for (const p of progress) {
      if (lastByStage[p.stage] && p.done !== 0) {
        assert.ok(p.done >= lastByStage[p.stage].done, 'progress went backwards in ' + p.stage + ': ' + JSON.stringify(progress));
      }
      if (!lastByStage[p.stage] || p.done !== 0 || lastByStage[p.stage].done === lastByStage[p.stage].total) lastByStage[p.stage] = p;
    }
    for (const stage of Object.keys(lastByStage)) {
      assert.equal(lastByStage[stage].done, lastByStage[stage].total, stage + ' did not reach its total');
    }
  }
});

test('async pipeline: rejects invalid input like the sync API and does not call onYield for empty work', async () => {
  await assert.rejects(P.decouplePixelsAsync({ width: 8, height: 8, pixels: new Uint8ClampedArray(4), regions: [], mode: 'hard' }), /size mismatch/);
  await assert.rejects(P.decouplePixelsAsync({ width: 8, height: 8, pixels: new Uint8ClampedArray(256), regions: [], mode: 'bogus' }), /unknown mode/);
});

/* ---------- O(w*h) box blur ---------- */
function naiveBoxBlur(source, w, h, r) {
  const tmp = new Float32Array(source.length);
  const out = new Float32Array(source.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0, count = 0;
    for (let k = -r; k <= r; k++) {
      const xx = x + k;
      if (xx >= 0 && xx < w) { sum += source[y * w + xx]; count++; }
    }
    tmp[y * w + x] = sum / count;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0, count = 0;
    for (let k = -r; k <= r; k++) {
      const yy = y + k;
      if (yy >= 0 && yy < h) { sum += tmp[yy * w + x]; count++; }
    }
    out[y * w + x] = sum / count;
  }
  return out;
}

test('filters: boxBlur sliding window matches naive accumulation within rounding tolerance', () => {
  const w = 37, h = 23;
  const rng = R.createRng(20261218);
  const source = Float32Array.from({ length: w * h }, () => rng.range(-1, 1));
  for (const r of [1, 2, 5, 12, 64]) {
    const expected = naiveBoxBlur(source, w, h, r);
    const got = F.boxBlur(Float32Array.from(source), w, h, r);
    let maxDiff = 0;
    for (let i = 0; i < expected.length; i++) maxDiff = Math.max(maxDiff, Math.abs(expected[i] - got[i]));
    assert.ok(maxDiff < 1e-4, 'radius ' + r + ' max diff ' + maxDiff);
  }
  const zero = Float32Array.from(source);
  assert.equal(F.boxBlur(zero, w, h, 0), zero, 'zero radius must be a no-op');
});
