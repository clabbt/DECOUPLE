/* DECOUPLE core · metadata.js
 * Pure structural metadata scanner (no decoding library). Reads the original file bytes
 * ONLY to report which metadata containers exist, so the UI can show residues and verify
 * exported files. Never feeds pixels to the processing pipeline.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Decouple = root.Decouple || {}; Object.assign(root.Decouple, factory()); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
  function ascii(b, o, n) {
    var s = '';
    for (var i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]);
    return s;
  }
  function startsWithBytes(b, o, e, str) {
    if (o + str.length > e) return false;
    for (var i = 0; i < str.length; i++) if (b[o + i] !== str.charCodeAt(i)) return false;
    return true;
  }
  function emptyFlags() {
    return { exif: false, gps: false, xmp: false, thumbnail: false, text: false, comment: false, icc: false, time: false, unknownApp: false, trailingBytes: false, truncated: false };
  }
  function uniq(arr) {
    var seen = Object.create(null), out = [];
    for (var i = 0; i < arr.length; i++) if (!seen[arr[i]]) { seen[arr[i]] = true; out.push(arr[i]); }
    return out;
  }

  /* TIFF/EXIF structure: returns {valid, gps, thumbnail} */
  function parseTiff(b, start, end) {
    var res = { valid: false, gps: false, thumbnail: false, time: false };
    if (end - start < 8) return res;
    var le = b[start] === 0x49 && b[start + 1] === 0x49;
    var be = b[start] === 0x4D && b[start + 1] === 0x4D;
    if (!le && !be) return res;
    function u16(o) { return le ? (b[o] | (b[o + 1] << 8)) : ((b[o] << 8) | b[o + 1]); }
    function u32(o) { return le ? ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0) : (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0); }
    if (u16(start + 2) !== 42) return res;
    res.valid = true;
    function typeSize(t) {
      if (t === 3 || t === 8) return 2;
      if (t === 4 || t === 9 || t === 11) return 4;
      if (t === 5 || t === 10 || t === 12) return 8;
      return 1;
    }
    function scanIfd(rel) {
      var o = start + rel;
      if (o + 2 > end) return 0;
      var n = u16(o); o += 2;
      for (var i = 0; i < n; i++) {
        if (o + 12 > end) break;
        var tag = u16(o), type = u16(o + 2), count = u32(o + 4);
        var size = typeSize(type) * count;
        var vo = size <= 4 ? (o + 8) : (start + u32(o + 8));
        if (tag === 0x8825) res.gps = true;
        if (tag === 0x0132 || tag === 0x9003 || tag === 0x9004) res.time = true;
        if (tag === 0x8769) { /* Exif sub-IFD present */ }
        if ((tag === 0x0201 || tag === 0x0202) && vo + 4 <= end) {
          var v = u32(vo);
          if (tag === 0x0201) res._thumbOff = v; else res._thumbLen = v;
        }
        o += 12;
      }
      if (o + 4 <= end) return u32(o);
      return 0;
    }
    var ifd0 = u32(start + 4);
    if (!ifd0) return res;
    var next = scanIfd(ifd0);
    if (next) scanIfd(next);
    if (res._thumbOff != null || res._thumbLen != null) res.thumbnail = true;
    /* An EXIF blob is itself flagged for removal regardless of thumbnail tags. */
    return res;
  }

  function finish(format, flags, chunks, unknownChunks, trailingBytes, chunkCount) {
    var uc = uniq(unknownChunks);
    var clean = !(flags.exif || flags.gps || flags.xmp || flags.thumbnail || flags.text || flags.comment || flags.icc || flags.time || flags.unknownApp || flags.trailingBytes || flags.truncated) && uc.length === 0;
    var parts = [format];
    var flagged = [];
    ['exif', 'gps', 'xmp', 'thumbnail', 'text', 'comment', 'icc', 'time', 'unknownApp', 'trailingBytes', 'truncated'].forEach(function (k) { if (flags[k]) flagged.push(k); });
    for (var i = 0; i < uc.length; i++) flagged.push('chunk:' + uc[i]);
    parts.push(clean ? 'CLEAN' : 'FLAGS:' + flagged.join(','));
    parts.push('chunks=' + uniq(chunks).join('/'));
    if (trailingBytes > 0) parts.push('trailingBytes=' + trailingBytes);
    return {
      format: format, clean: clean, flags: flags, chunks: uniq(chunks), unknownChunks: uc,
      trailingBytes: trailingBytes, chunkCount: chunkCount, detail: parts.join(' | ')
    };
  }

  function scanPNG(b) {
    var flags = emptyFlags(), chunks = [], unknown = [], pos = 8, len = b.length, iendEnd = -1, count = 0;
    while (pos + 8 <= len) {
      var clen = u32be(b, pos);
      var type = ascii(b, pos + 4, 4);
      var dStart = pos + 8, dEnd = dStart + clen;
      if (dEnd + 4 > len) { flags.truncated = true; break; }
      count++; chunks.push(type);
      if (type === 'IHDR' || type === 'PLTE' || type === 'IDAT' || type === 'IEND' || type === 'tRNS' || type === 'sRGB' || type === 'gAMA' || type === 'cHRM' || type === 'pHYs' || type === 'bKGD' || type === 'sBIT' || type === 'cICP' || type === 'mDCV' || type === 'cLLI') {
        /* color / structure chunks: allowed */
      } else if (type === 'eXIf') {
        flags.exif = true;
        var t = parseTiff(b, dStart, dEnd);
        if (t.gps) flags.gps = true;
        if (t.thumbnail) flags.thumbnail = true;
        if (t.time) flags.time = true;
      } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        var kEnd = dStart;
        while (kEnd < dEnd && b[kEnd] !== 0) kEnd++;
        var kw = ascii(b, dStart, kEnd - dStart).toLowerCase();
        if (kw.indexOf('xml:xmp') >= 0) flags.xmp = true; else flags.text = true;
      } else if (type === 'iCCP') {
        flags.icc = true;
      } else if (type === 'tIME') {
        flags.time = true;
      } else {
        unknown.push(type);
      }
      pos = dEnd + 4;
      if (type === 'IEND') { iendEnd = pos; break; }
    }
    var trailing = iendEnd > 0 && len > iendEnd ? len - iendEnd : 0;
    if (trailing > 0) flags.trailingBytes = true;
    if (iendEnd < 0) flags.truncated = true;
    return finish('PNG', flags, chunks, unknown, trailing, count);
  }

  function scanJPEG(b) {
    var flags = emptyFlags(), chunks = [], unknown = [], len = b.length;
    var pos = 2, eoiEnd = -1, count = 0, truncated = false;
    outer:
    while (pos < len) {
      if (b[pos] !== 0xFF) break;
      while (pos < len && b[pos] === 0xFF) pos++;
      if (pos >= len) { truncated = true; break; }
      var marker = b[pos++];
      if (marker === 0xD9) { eoiEnd = pos; break; }
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
      if (pos + 2 > len) { truncated = true; break; }
      var segLen = u16be(b, pos);
      if (segLen < 2) { truncated = true; break; }
      var dStart = pos + 2, dEnd = pos + segLen;
      if (dEnd > len) { truncated = true; break; }
      count++;
      if (marker === 0xE0) {
        if (startsWithBytes(b, dStart, dEnd, 'JFIF\0')) chunks.push('APP0/JFIF');
        else if (startsWithBytes(b, dStart, dEnd, 'JFXX\0')) { flags.thumbnail = true; chunks.push('APP0/JFXX'); }
        else { flags.unknownApp = true; unknown.push('APP0'); }
      } else if (marker === 0xE1) {
        if (startsWithBytes(b, dStart, dEnd, 'Exif\0\0')) {
          flags.exif = true; chunks.push('APP1/Exif');
          var t = parseTiff(b, dStart + 6, dEnd);
          if (t.gps) flags.gps = true;
          if (t.thumbnail) flags.thumbnail = true;
          if (t.time) flags.time = true;
        } else if (startsWithBytes(b, dStart, dEnd, 'http://ns.adobe.com/xap/1.0/\0')) {
          flags.xmp = true; chunks.push('APP1/XMP');
        } else { flags.unknownApp = true; unknown.push('APP1'); }
      } else if (marker === 0xE2) {
        if (startsWithBytes(b, dStart, dEnd, 'ICC_PROFILE\0')) { flags.icc = true; chunks.push('APP2/ICC'); }
        else { flags.unknownApp = true; unknown.push('APP2'); }
      } else if (marker === 0xED) {
        flags.comment = true; chunks.push('APP13/IPTC');
      } else if (marker === 0xEE) {
        chunks.push('APP14/Adobe');
      } else if (marker >= 0xE3 && marker <= 0xEF) {
        flags.unknownApp = true; unknown.push('APP' + (marker - 0xE0));
      } else if (marker === 0xFE) {
        flags.comment = true; chunks.push('COM');
      } else if (marker === 0xDA) {
        chunks.push('SOS');
        var p = dEnd;
        while (p + 1 < len) {
          if (b[p] === 0xFF) {
            var nb = b[p + 1];
            if (nb === 0x00 || (nb >= 0xD0 && nb <= 0xD7)) { p += 2; continue; }
            if (nb === 0xFF) { p++; continue; }
            if (nb === 0xD9) { eoiEnd = p + 2; break; }
            break;
          }
          p++;
        }
        if (eoiEnd > 0) break outer;
        pos = p;
        if (pos <= dEnd && p + 1 >= len) { truncated = true; break; }
        continue;
      } else {
        chunks.push('0x' + marker.toString(16).toUpperCase());
      }
      pos = dEnd;
    }
    if (eoiEnd < 0) { flags.truncated = true; }
    var trailing = eoiEnd > 0 && len > eoiEnd ? len - eoiEnd : 0;
    if (trailing > 0) flags.trailingBytes = true;
    if (truncated) flags.truncated = true;
    return finish('JPEG', flags, chunks, unknown, trailing, count);
  }

  function scanWEBP(b) {
    var flags = emptyFlags(), chunks = [], unknown = [], len = b.length;
    var riffEnd = 8 + u32le(b, 4);
    var pos = 12, count = 0;
    /* RIFF declares the payload length; a file shorter than the declaration is
     * truncated even if every chunk header we managed to read looked valid. */
    if (riffEnd > len) flags.truncated = true;
    var limit = Math.min(len, riffEnd);
    while (pos + 8 <= limit) {
      var cc = ascii(b, pos, 4);
      var size = u32le(b, pos + 4);
      var dStart = pos + 8, dEnd = dStart + size;
      if (dEnd > limit) { flags.truncated = true; break; }
      count++; chunks.push(cc);
      if (cc === 'VP8 ' || cc === 'VP8L' || cc === 'VP8X' || cc === 'ALPH' || cc === 'ANIM' || cc === 'ANMF') {
        /* structural */
      } else if (cc === 'EXIF') {
        flags.exif = true;
        var t = parseTiff(b, dStart, dEnd);
        if (t.gps) flags.gps = true;
        if (t.thumbnail) flags.thumbnail = true;
        if (t.time) flags.time = true;
      } else if (cc === 'XMP ') {
        flags.xmp = true;
      } else if (cc === 'ICCP') {
        flags.icc = true;
      } else {
        unknown.push(cc);
      }
      pos = dEnd + (size & 1);
    }
    var trailing = riffEnd < len ? len - riffEnd : 0;
    if (trailing > 0) flags.trailingBytes = true;
    return finish('WEBP', flags, chunks, unknown, trailing, count);
  }

  function scanMetadata(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return scanPNG(b);
    if (b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return scanJPEG(b);
    if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return scanWEBP(b);
    var f = emptyFlags();
    if (b.length >= 4 && ascii(b, 0, 3) === 'GIF') { f.unknownApp = true; return finish('GIF', f, ['GIF'], ['GIF'], 0, 0); }
    f.unknownApp = true;
    return finish('UNKNOWN', f, [], ['UNKNOWN'], 0, 0);
  }

  /* Strip browser-encoder-injected metadata containers from a freshly encoded file.
   * Pixels are untouched: SVG unused, only container segments/chunks carrying ICC/EXIF/XMP/text
   * are removed so the encoded export matches DECOUPLE's CLEAN metadata contract. */
  var PNG_KEEP = { IHDR: 1, PLTE: 1, IDAT: 1, IEND: 1, tRNS: 1, sRGB: 1, gAMA: 1, cHRM: 1, pHYs: 1, bKGD: 1, sBIT: 1, cICP: 1, mDCV: 1, cLLI: 1 };

  /* Pre-sized typed-array assembly. Byte-by-byte push into a plain JS array
   * inflates memory several-fold on multi-megabyte exports and can OOM the
   * renderer; collecting subarray views and copying once keeps peak memory
   * close to exactly two copies (input + output). */
  function assembleBytes(parts, total) {
    var out = new Uint8Array(total), off = 0;
    for (var i = 0; i < parts.length; i++) {
      out.set(parts[i], off);
      off += parts[i].length;
    }
    return out;
  }

  function sanitizePNG(b) {
    var len = b.length;
    if (len < 8) return b;
    var parts = [b.subarray(0, 8)], total = 8;
    var pos = 8, foundIEND = false;
    while (pos + 8 <= len) {
      var clen = u32be(b, pos);
      var type = ascii(b, pos + 4, 4);
      var chunkEnd = pos + 8 + clen + 4;
      if (chunkEnd > len) return b;
      if (PNG_KEEP[type]) {
        parts.push(b.subarray(pos, chunkEnd));
        total += chunkEnd - pos;
      }
      pos = chunkEnd;
      if (type === 'IEND') { foundIEND = true; break; }
    }
    if (!foundIEND) return b;
    return assembleBytes(parts, total);
  }

  function sanitizeJPEG(b) {
    var len = b.length;
    if (len < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return b;
    var parts = [b.subarray(0, 2)], total = 2;
    var pos = 2, ok = false;
    while (pos < len) {
      if (b[pos] !== 0xFF) return b;
      while (pos < len && b[pos] === 0xFF) pos++;
      if (pos >= len) return b;
      var marker = b[pos++];
      if (marker === 0xD9) { parts.push(b.subarray(pos - 2, pos)); total += 2; ok = true; break; }
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { parts.push(b.subarray(pos - 2, pos)); total += 2; continue; }
      if (pos + 2 > len) return b;
      var segLen = u16be(b, pos);
      if (segLen < 2 || pos + segLen > len) return b;
      var dStart = pos + 2, dEnd = pos + segLen;
      if (marker === 0xDA) {
        parts.push(b.subarray(pos - 2, dEnd)); total += dEnd - (pos - 2);
        var p = dEnd, found = -1;
        while (p + 1 < len) {
          if (b[p] === 0xFF) {
            var nb = b[p + 1];
            if (nb === 0x00 || (nb >= 0xD0 && nb <= 0xD7)) { p += 2; continue; }
            if (nb === 0xFF) { p++; continue; }
            if (nb === 0xD9) { found = p + 2; break; }
            break;
          }
          p++;
        }
        if (found < 0) return b;
        parts.push(b.subarray(dEnd, found)); total += found - dEnd;
        ok = true;
        break;
      }
      var keep = true;
      if (marker === 0xFE) keep = false;
      else if (marker >= 0xE0 && marker <= 0xEF) {
        keep = marker === 0xE0 && startsWithBytes(b, dStart, dEnd, 'JFIF\0');
      }
      if (keep) { parts.push(b.subarray(pos - 2, dEnd)); total += dEnd - (pos - 2); }
      pos = dEnd;
    }
    if (!ok) return b;
    return assembleBytes(parts, total);
  }

  function sanitizeWEBP(b) {
    var len = b.length;
    if (len < 12 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return b;
    var riffEnd = 8 + u32le(b, 4);
    if (riffEnd > len || riffEnd < 12) return b;
    var chunks = [], pos = 12, total = 4;
    while (pos + 8 <= riffEnd) {
      var cc = ascii(b, pos, 4);
      var size = u32le(b, pos + 4);
      var dEnd = pos + 8 + size;
      if (dEnd > riffEnd) return b;
      var pad = size & 1;
      var next = dEnd + pad;
      if (next > riffEnd) pad = riffEnd - dEnd;
      var keep = cc === 'VP8 ' || cc === 'VP8L' || cc === 'VP8X' || cc === 'ALPH' || cc === 'ANIM' || cc === 'ANMF';
      if (keep) {
        var copy = new Uint8Array(8 + size + pad);
        copy.set(b.subarray(pos, pos + 8 + size), 0);
        if (cc === 'VP8X' && size >= 1) copy[8] = copy[8] & ~(0x20 | 0x08 | 0x04);
        chunks.push(copy);
        total += copy.length;
      }
      pos = next;
    }
    if (!chunks.length) return b;
    var out = new Uint8Array(8 + total);
    out[0] = 82; out[1] = 73; out[2] = 70; out[3] = 70;
    out[4] = total & 0xFF; out[5] = (total >>> 8) & 0xFF; out[6] = (total >>> 16) & 0xFF; out[7] = (total >>> 24) & 0xFF;
    out[8] = 87; out[9] = 69; out[10] = 66; out[11] = 80;
    var off = 12;
    for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
    return out;
  }

  function sanitizeEncoded(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return sanitizePNG(b);
    if (b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return sanitizeJPEG(b);
    if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return sanitizeWEBP(b);
    return b;
  }

  return { scanMetadata: scanMetadata, parseTiff: parseTiff, sanitizeEncoded: sanitizeEncoded };
});
