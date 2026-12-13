// @ts-check
'use strict';
const fs = require('node:fs');
const { isCompressedCodexTranscript, readCompressedCodexTranscript } = require('../../shared/providers/codex/transcript');

/** @typedef {number|Buffer} Source */

// Keep the fd whose identity the caller verified. The caller owns its
// lifetime. Decoded bytes are local to a single read, never cached or sent.
/** @param {string} file @param {number} fd @returns {Source} */
function transcriptSource(file, fd) {
  if (!isCompressedCodexTranscript(file)) return fd;
  const pinned = /** @type {typeof fs} */ (/** @type {unknown} */ ({
    openSync: () => fd, fstatSync: fs.fstatSync, readSync: fs.readSync, closeSync() {}
  }));
  return readCompressedCodexTranscript(file, {fs:pinned});
}

/** @param {Source} source @param {number} start @param {number} length */
function read(source, start, length) {
  if (typeof source !== 'number') {
    if (start + length > source.length) throw new Error('Short decoded read');
    return source.subarray(start,start + length);
  }
  const bytes = Buffer.alloc(length);
  if (fs.readSync(source,bytes,0,length,start) !== length) throw new Error('Short read');
  return bytes;
}

module.exports = { transcriptSource, read };
