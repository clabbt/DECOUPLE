/* DECOUPLE core · rng.js
 * Independent random sources. Real runs draw seeds from CSPRNG; tests pass fixed seeds.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Decouple = root.Decouple || {}; Object.assign(root.Decouple, factory()); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function createSeed() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      var a = new Uint32Array(1);
      crypto.getRandomValues(a);
      return a[0] >>> 0;
    }
    return (Math.random() * 0xffffffff) >>> 0;
  }

  function mixSeed(seed, salt) {
    var s = ((seed >>> 0) ^ Math.imul((salt >>> 0) + 0x9e3779b9, 0x85ebca6b)) >>> 0;
    s = Math.imul(s ^ (s >>> 16), 0x7feb352d) >>> 0;
    s = Math.imul(s ^ (s >>> 15), 0x846ca68b) >>> 0;
    return (s ^ (s >>> 16)) >>> 0;
  }

  function createRng(seed) {
    var s = (seed >>> 0) || 0x9e3779b9;
    function next() {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    var rng = {
      next: next,
      uint32: function () { return (next() * 4294967296) >>> 0; },
      range: function (min, max) { return min + (max - min) * next(); },
      int: function (min, max) { return Math.floor(min + (max - min + 1) * next()); },
      pick: function (arr) { return arr[Math.floor(next() * arr.length)]; },
      bool: function (p) { return next() < (p == null ? 0.5 : p); },
      fork: function (salt) { return createRng(mixSeed(s, salt == null ? 1 : salt)); }
    };
    return rng;
  }

  function randomBytes(len, rng) {
    var out = new Uint8Array(len);
    if (rng) {
      for (var i = 0; i < len; i++) out[i] = rng.int(0, 255);
      return out;
    }
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      for (var j = 0; j < len; j += 65536) {
        crypto.getRandomValues(out.subarray(j, Math.min(len, j + 65536)));
      }
      return out;
    }
    for (var k = 0; k < len; k++) out[k] = Math.floor(Math.random() * 256);
    return out;
  }

  return { createSeed: createSeed, mixSeed: mixSeed, createRng: createRng, randomBytes: randomBytes };
});
