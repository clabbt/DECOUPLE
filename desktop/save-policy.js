/* DECOUPLE — export filename/path validation shared by the IPC handler and tests. */
'use strict';

const path = require('node:path');

const ALLOWED_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

function sanitizeFilename(name) {
  return path.basename(String(name || '')).replace(/[\\/:*?"<>|]/g, '_') || 'decouple-export.png';
}

function validateSuggestedName(name) {
  const filename = sanitizeFilename(name);
  const ext = path.extname(filename).toLowerCase();
  if (ALLOWED_EXTS.indexOf(ext) < 0) return { ok: false, error: 'unsupported export extension' };
  return { ok: true, filename: filename, ext: ext };
}

/* The native Save As dialog offers an "all files" filter, so validate the
 * FINAL chosen path as well — not only the suggested name from the renderer. */
function validateTargetPath(targetPath) {
  const ext = path.extname(String(targetPath || '')).toLowerCase();
  if (ALLOWED_EXTS.indexOf(ext) < 0) {
    return { ok: false, error: 'unsupported export extension: ' + (ext || '(none)') };
  }
  return { ok: true, ext: ext };
}

module.exports = { ALLOWED_EXTS, sanitizeFilename, validateSuggestedName, validateTargetPath };
