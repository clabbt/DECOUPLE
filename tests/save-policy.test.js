'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../desktop/save-policy.js');

test('save policy: suggested filename is extension-checked', () => {
  assert.deepEqual(P.validateSuggestedName('doc.png'), { ok: true, filename: 'doc.png', ext: '.png' });
  assert.equal(P.validateSuggestedName('doc.PNG').ok, true);
  assert.equal(P.validateSuggestedName('doc.jpeg').ok, true);
  assert.equal(P.validateSuggestedName('doc.txt').ok, false);
  assert.equal(P.validateSuggestedName('doc').ok, false);
  assert.equal(P.validateSuggestedName('').ok, true); // falls back to decouple-export.png
  assert.equal(P.validateSuggestedName('').filename, 'decouple-export.png');
});

test('save policy: final target path must retain a supported extension', () => {
  for (const p of ['doc.png', 'doc.jpg', 'doc.jpeg', 'doc.webp', 'DOC.WEBP']) {
    assert.equal(P.validateTargetPath(p).ok, true, p);
  }
  for (const p of ['doc.txt', 'doc', 'doc.png.txt', '', null, undefined]) {
    assert.equal(P.validateTargetPath(p).ok, false, String(p));
  }
  assert.match(P.validateTargetPath('doc.txt').error, /unsupported/);
});

test('save policy: unsafe filename characters are neutralised', () => {
  assert.equal(P.sanitizeFilename('a|b*c?.png'), 'a_b_c_.png');
  assert.equal(P.sanitizeFilename(''), 'decouple-export.png');
});
