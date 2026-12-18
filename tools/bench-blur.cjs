'use strict';
const F = require('../js/core/filters.js');
function naive(src, w, h, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += src[y * w + xx]; c++; } }
    tmp[y * w + x] = s / c;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; c++; } }
    out[y * w + x] = s / c;
  }
  return out;
}
const w = 2000, h = 1200;
const src = new Float32Array(w * h);
for (let i = 0; i < src.length; i++) src[i] = Math.sin(i * 0.001);
for (const r of [1, 3, 8]) {
  let t = process.hrtime.bigint();
  const a = naive(src, w, h, r);
  const oldMs = Number(process.hrtime.bigint() - t) / 1e6;
  t = process.hrtime.bigint();
  const b = F.boxBlur(Float32Array.from(src), w, h, r);
  const newMs = Number(process.hrtime.bigint() - t) / 1e6;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
  console.log(JSON.stringify({ radius: r, oldMs: +oldMs.toFixed(1), newMs: +newMs.toFixed(1), speedup: +(oldMs / newMs).toFixed(1), maxDiff: +diff.toExponential(2) }));
}
