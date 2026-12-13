// @ts-check
'use strict';

/** @type {typeof import('gpt-tokenizer/encoding/o200k_base') | undefined} */
let encoding;
const literal = { disallowedSpecial: new Set() };

/** Worker only. Bound BPE work even on long unbroken strings. Each cut can
 * slightly change the estimate. Never split a UTF-16 surrogate pair.
 * @param {string} text
 */
function countText(text) {
  if (!encoding) {
    encoding = require('gpt-tokenizer/encoding/o200k_base');
    encoding.setMergeCacheSize(0);
  }
  let count = 0;
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + 1024);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
    count += encoding.countTokens(text.slice(start, end), literal);
    start = end;
  }
  return count;
}

module.exports = { countText };
