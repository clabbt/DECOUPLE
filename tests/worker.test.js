'use strict';
/* Unit tests for the generated Blob-Worker bundle (assets/core-worker-source.js).
 * The bundle is executed in a Node vm sandbox that mirrors the Web Worker global
 * scope; no DOM/OffscreenCanvas is provided, which also exercises the preflight
 * fallback signal for glyph decoys.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { buildWorkerSource, OUT_FILE, CORE_FILES, BOOTSTRAP_FILE } = require('../tools/build-worker.cjs');

const ROOT = require('node:path').resolve(__dirname, '..');

function bootWorker() {
  const messages = [];
  const sandbox = { console, postMessage(m) { messages.push(m); } };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(OUT_FILE, 'utf8'), sandbox);
  assert.equal(typeof sandbox.DECOUPLE_WORKER_SOURCE, 'string', 'worker source string missing');
  vm.runInContext(sandbox.DECOUPLE_WORKER_SOURCE, sandbox);
  assert.equal(typeof sandbox.onmessage, 'function', 'worker onmessage not installed');
  sandbox.__messages = messages;
  return { sandbox, messages };
}

function makeFrame(w, h) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      px[k] = (x * 7 + y * 3) & 255;
      px[k + 1] = (x * 5 + y * 11) & 255;
      px[k + 2] = (x * 13 + y * 2) & 255;
      px[k + 3] = 255;
    }
  }
  return px;
}

function run(sandbox, request) {
  sandbox.onmessage({ data: request });
  return sandbox.__messages.splice(0);
}

test('worker: generated bundle is in sync with js/core sources', () => {
  assert.equal(fs.readFileSync(OUT_FILE, 'utf8'), buildWorkerSource(),
    'assets/core-worker-source.js is stale: run node tools/build-worker.cjs');
  for (const name of CORE_FILES) assert.ok(fs.existsSync(`${ROOT}/js/core/${name}`), name);
  assert.ok(fs.existsSync(`${ROOT}/js/core/${BOOTSTRAP_FILE}`));
});

test('worker: hard mode preserves outside pixels, fills regions and keeps audit at zero reads', () => {
  const { sandbox } = bootWorker();
  const W = 48, H = 32;
  const px = makeFrame(W, H);
  const original = new Uint8ClampedArray(px);
  const region = { x: 12, y: 8, w: 14, h: 10 };
  const msgs = run(sandbox, {
    type: 'process', id: 1, width: W, height: H, workBuffer: px.buffer,
    regions: [region], mode: 'hard', params: { fill: 'solid', color: [26, 26, 58] },
    seeds: { hard: 123 }, interference: { enabled: false }
  });
  const done = msgs.find((m) => m.type === 'done');
  const err = msgs.find((m) => m.type === 'error');
  assert.ok(done, 'expected done message, got error: ' + (err && err.message));
  assert.equal(done.id, 1);
  const out = new Uint8ClampedArray(done.buffer);
  assert.equal(out.length, W * H * 4);
  // outside pixel unchanged
  assert.deepEqual(Array.from(out.slice(0, 4)), Array.from(original.slice(0, 4)));
  // inside pixel replaced with fill colour
  const k = ((region.y + 3) * W + region.x + 3) * 4;
  assert.deepEqual(Array.from(out.slice(k, k + 4)), [26, 26, 58, 255]);
  assert.equal(done.audit.outsidePixelsCopied, W * H - region.w * region.h);
  assert.equal(done.audit.regionPixelsRead, 0);
  assert.equal(done.audit.blockedReads, 0);
  assert.equal(done.audit.violations.length, 0);
  const stages = msgs.filter((m) => m.type === 'progress').map((m) => m.stage);
  assert.ok(stages.includes('handoff'), 'handoff progress missing: ' + stages.join(','));
  assert.ok(stages.includes('regions'), 'regions progress missing: ' + stages.join(','));
});

test('worker: decoy blocks samples outside only and reports sample/decoy/regions progress', () => {
  const { sandbox } = bootWorker();
  const W = 64, H = 48;
  const px = makeFrame(W, H);
  const original = new Uint8ClampedArray(px);
  const region = { x: 20, y: 12, w: 18, h: 14 };
  const msgs = run(sandbox, {
    type: 'process', id: 'decoy-1', width: W, height: H, workBuffer: px.buffer,
    regions: [region], mode: 'decoy', params: { sampleBand: 10, decoyType: 'blocks', blockSize: 8 },
    seeds: { decoy: 424242 }, interference: { enabled: false }
  });
  const done = msgs.find((m) => m.type === 'done');
  assert.ok(done, 'decoy worker failed: ' + JSON.stringify(msgs.find((m) => m.type === 'error')));
  assert.equal(done.id, 'decoy-1');
  assert.equal(done.result.mode, 'decoy');
  assert.ok(done.audit.sampleReads > 0, 'decoy must sample outside environment');
  assert.equal(done.audit.regionPixelsRead, 0);
  assert.equal(done.audit.violations.length, 0);
  const out = new Uint8ClampedArray(done.buffer);
  const outsideK = (2 * W + 2) * 4;
  assert.deepEqual(Array.from(out.slice(outsideK, outsideK + 4)), Array.from(original.slice(outsideK, outsideK + 4)));
  const insideK = ((region.y + 4) * W + region.x + 4) * 4;
  assert.notDeepEqual(Array.from(out.slice(insideK, insideK + 4)), Array.from(original.slice(insideK, insideK + 4)));
  const stages = new Set(msgs.filter((m) => m.type === 'progress').map((m) => m.stage));
  for (const stage of ['handoff', 'sample', 'decoy', 'regions']) assert.ok(stages.has(stage), 'missing progress stage ' + stage);
});

test('worker: glyph decoys without OffscreenCanvas ask the host to fall back', () => {
  const { sandbox } = bootWorker();
  const W = 40, H = 30;
  const px = makeFrame(W, H);
  const msgs = run(sandbox, {
    type: 'process', id: 7, width: W, height: H, workBuffer: px.buffer,
    regions: [{ x: 8, y: 8, w: 16, h: 12 }], mode: 'decoy',
    params: { sampleBand: 10, decoyType: 'glyphs', blockSize: 8 },
    seeds: { decoy: 1 }, interference: { enabled: false }
  });
  const err = msgs.find((m) => m.type === 'error');
  assert.ok(err, 'expected preflight error');
  assert.equal(err.stage, 'preflight');
  assert.equal(err.fallback, true);
  assert.equal(err.buffer, null);
  assert.match(err.message, /OffscreenCanvas/);
});

test('worker: output matches the main-thread pipeline byte-for-byte for deterministic seeds', () => {
  const { sandbox } = bootWorker();
  const P = require('../js/core/pipeline.js');
  const W = 80, H = 56;
  const region = { x: 24, y: 16, w: 20, h: 14 };
  const seeds = { hard: 99, decoy: 0x123456, interference: 0x775533 };
  const interference = { enabled: true, alpha: 0.25, scale: 3, blur: 1, fullFrame: false };
  for (const mode of ['hard', 'decoy']) {
    const params = mode === 'hard'
      ? { fill: 'noise', color: [26, 26, 58] }
      : { sampleBand: 10, decoyType: 'blocks', blockSize: 6 };
    const workMain = makeFrame(W, H);
    const auditMain = P.createAudit();
    const canvasMain = P.buildOutsideOnlyPixels({
      width: W, height: H, regions: [region], audit: auditMain,
      readSegment: (x, y, len) => workMain.subarray((y * W + x) * 4, (y * W + x) * 4 + len)
    });
    P.decouplePixels({ width: W, height: H, pixels: canvasMain, regions: [region], mode, params, seeds, interference, audit: auditMain });

    const msgs = run(sandbox, {
      type: 'process', id: 'parity-' + mode, width: W, height: H, workBuffer: makeFrame(W, H).buffer,
      regions: [region], mode, params, seeds, interference
    });
    const done = msgs.find((m) => m.type === 'done');
    assert.ok(done, mode + ' worker failed: ' + JSON.stringify(msgs.find((m) => m.type === 'error')));
    const out = new Uint8ClampedArray(done.buffer);
    assert.equal(out.length, canvasMain.length);
    let diff = 0;
    for (let i = 0; i < out.length; i++) if (out[i] !== canvasMain[i]) diff++;
    assert.equal(diff, 0, mode + ' worker output differs from main-thread output in ' + diff + ' bytes');
    assert.equal(done.audit.outsidePixelsCopied, auditMain.outsidePixelsCopied);
    assert.equal(done.audit.sampleReads, auditMain.sampleReads);
    assert.equal(done.audit.regionPixelsRead, 0);
  }
});

test('worker: invalid payload fails in handoff stage with empty audit and no buffer', () => {
  const { sandbox } = bootWorker();
  const msgs = run(sandbox, { type: 'process', id: 9, width: 10, height: 10, workBuffer: null });
  const err = msgs.find((m) => m.type === 'error');
  assert.ok(err);
  assert.equal(err.stage, 'handoff');
  assert.equal(err.fallback, false);
  assert.equal(err.buffer, null);
  assert.equal(err.audit.outsidePixelsCopied, 0);
  assert.equal(err.audit.regionPixelsRead, 0);
});

test('worker: reuses the transferred work buffer in place (no second full-frame canvas)', () => {
  const { sandbox } = bootWorker();
  const W = 52, H = 36;
  const px = makeFrame(W, H);
  const original = new Uint8ClampedArray(px);
  const region = { x: 10, y: 8, w: 14, h: 10 };
  const req = {
    type: 'process', id: 'in-place', width: W, height: H, workBuffer: px.buffer,
    regions: [region], mode: 'hard', params: { fill: 'solid', color: [9, 8, 7] },
    seeds: { hard: 3 }, interference: { enabled: false }
  };
  const msgs = run(sandbox, req);
  const done = msgs.find((m) => m.type === 'done');
  assert.ok(done, 'in-place worker failed: ' + JSON.stringify(msgs.find((m) => m.type === 'error')));
  assert.equal(done.buffer, req.workBuffer, 'worker must return the same ArrayBuffer it received');
  const out = new Uint8ClampedArray(done.buffer);
  const inside = ((region.y + 2) * W + region.x + 2) * 4;
  assert.deepEqual(Array.from(out.slice(inside, inside + 4)), [9, 8, 7, 255]);
  const outside = (1 * W + 1) * 4;
  assert.deepEqual(Array.from(out.slice(outside, outside + 4)), Array.from(original.slice(outside, outside + 4)));
  assert.equal(done.audit.outsidePixelsCopied, W * H - region.w * region.h);
  assert.equal(done.audit.regionPixelsRead, 0);
  assert.equal(done.audit.violations.length, 0);
});
