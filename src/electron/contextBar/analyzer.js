// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ContextHistory } = require('./history');
const { countText } = require('./tokenizer');
const { fingerprint: version } = require('./binding');
const { transcriptSource, read } = require('./transcriptIO');
/** @typedef {import('./transcriptIO').Source} Source */

const HEADER_LIMIT = 8 * 1024 * 1024;
const ROW_LIMIT = 16 * 1024 * 1024;
const decoder = new TextDecoder('utf8', { fatal: true });

// No carry buffer survives a refresh. Resume at the last committed newline,
// even when a partial record ends in the middle of a multi-byte character.
/** @param {Source} fd @param {number} start @param {number} end @param {number} chunkSize */
function* records(fd, start, end, chunkSize) {
  /** @type {Buffer[]} */
  let parts = [];
  let size = 0;
  for (let pos = start; pos < end; pos += chunkSize) {
    const chunk = read(fd, pos, Math.min(chunkSize, end - pos));
    for (let offset = 0; offset < chunk.length;) {
      const nl = chunk.indexOf(10, offset);
      const slice = chunk.subarray(offset, nl < 0 ? chunk.length : nl);
      size += slice.length;
      if (size <= ROW_LIMIT) parts.push(slice);
      if (nl < 0) break;
      const bytes = size > ROW_LIMIT ? null : parts.length === 1 ? slice : Buffer.concat(parts);
      yield { bytes, next: pos + nl + 1 };
      parts = [];
      size = 0;
      offset = nl + 1;
    }
  }
}

/** @param {Buffer} bytes */
function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Check the old end as well as the inode. A writer may truncate and regrow
// the same file between polls. Rollouts otherwise follow append-only semantics.
/** @param {Source} fd @param {number} size */
function anchor(fd, size) {
  const length = Math.min(size, 4096);
  return hash(read(fd, size - length, length));
}

/** @param {string} file */
function localStat(file) {
  if (!path.isAbsolute(file) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(file))
    || path.relative(file, fs.realpathSync.native(file))) throw new Error('Non-local binding');
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('Not a file');
  return stat;
}

/** @typedef {Pick<import('./binding').Bound,'file'|'nativeSessionId'|'prefixes'|'leafVersion'>} Hit */
/** @typedef {{file:string, identity:string, version:string, size:number, offset:number, anchor:string, stagedTail:boolean, history:InstanceType<typeof ContextHistory>}} Cache */

/** @param {Cache['history']} history @param {Source} fd @param {number} start @param {number} end
 * @param {import('./binding').Prefix} [range] */
function replay(history, fd, start, end, range) {
  let offset = start;
  let ordinal = range?.first ?? 0;
  for (const { bytes, next } of records(fd, start, end, 256 * 1024)) {
    offset = next;
    if (range && ordinal >= range.limit) throw new Error('Parent exceeds inherited ordinal');
    if (!bytes) {
      if (range) throw new Error('Invalid inherited record');
      history.activity.gap();
      history.invalidate('limit');
      continue;
    }
    let record;
    try {
      const line = decoder.decode(bytes);
      if (!line.trim()) continue;
      record = JSON.parse(line);
    } catch (error) {
      if (range) throw error;
      history.activity.gap();
      history.invalidate('invalid');
      continue;
    }
    if (range && record?.ordinal != null && record.ordinal !== ordinal) throw new Error('Parent ordinal mismatch');
    ordinal++;
    history.apply(record, range?.ancestor);
  }
  if (range && ordinal !== range.limit) throw new Error('Incomplete inherited range');
  return offset;
}

// Replay each inherited range once on a cold read. The next page's header
// specifies the cutoff; the rest of its parent belongs to a discarded tail.
/** @param {Cache['history']} history @param {import('./binding').Prefix} prefix */
function inherit(history, prefix) {
  if (version(localStat(prefix.file)) !== prefix.version) throw new Error('Changed parent');
  const fd = fs.openSync(prefix.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (version(fs.fstatSync(fd, { bigint: true })) !== prefix.version ||
        replay(history, transcriptSource(prefix.file,fd), prefix.start, prefix.end, prefix) !== prefix.end) throw new Error('Incomplete parent');
  } finally { fs.closeSync(fd); }
}

/**
 * Synchronous, single-selection, worker-local only. Pass the trusted B2 hit,
 * never a path from IPC. Clear on lost binding or source change; once stopped
 * terminate the worker to unload its vocabulary.
 * @param {{count?:(text:string)=>number}} [options]
 */
function createContextAnalyzer(options = {}) {
  /** @type {Cache|null} */
  let cache = null;
  function clear() { cache = null; }

  /** @param {number} fd @param {Hit} hit @param {string} expected */
  function refresh(fd, { file, nativeSessionId, prefixes, leafVersion }, expected) {
    if (leafVersion && expected !== leafVersion) throw new Error('Changed continuation');
    const stat = fs.fstatSync(fd, { bigint: true });
    if (version(stat) !== expected) throw new Error('Changed file');
    const source = transcriptSource(file,fd);
    const size = typeof source === 'number' ? Number(stat.size) : source.length;
    if (!Number.isSafeInteger(size)) throw new Error('Invalid file size');
    const header = records(source, 0, Math.min(size, HEADER_LIMIT), 16 * 1024).next().value;
    if (!header?.bytes || !nativeSessionId) throw new Error('Missing header');
    const meta = JSON.parse(decoder.decode(header.bytes));
    if (meta?.type !== 'session_meta' || meta.payload?.id !== nativeSessionId) throw new Error('Wrong session');

    const identity = [stat.dev, stat.ino, stat.birthtimeNs, hash(header.bytes), JSON.stringify(prefixes)].join(':');
    if (!cache || cache.file !== file || cache.identity !== identity || size < cache.size
      || ((cache.size === size || cache.stagedTail || source !== fd) && cache.version !== expected) ||
      cache.anchor !== anchor(source, cache.size)) {
      cache = {
        file, identity, version: '', size: 0, offset: header.next, anchor: '', stagedTail:false,
        history: new ContextHistory(meta.payload, options.count ?? countText)
      };
      if (typeof meta.timestamp === 'string') cache.history.updatedAt = Date.parse(meta.timestamp) || 0;
      for (const prefix of prefixes ?? []) inherit(cache.history, prefix);
      if (prefixes?.length && cache.history.context) cache.history.meterStatus = 'inherited';
    }
    const { history } = cache;
    if (cache.version !== expected) {
      cache.anchor = anchor(source, size);
      cache.offset = replay(history, source, cache.offset, size);
      // A valid final object need not have a trailing newline. If it grows,
      // rebuild instead of applying that provisional record a second time.
      if (cache.offset < size && size - cache.offset <= ROW_LIMIT) {
        let tail;
        const bytes = read(source,cache.offset,size-cache.offset);
        try { tail = JSON.parse(decoder.decode(bytes)); } catch (_) { /* still being written */ }
        if (tail && typeof tail.type === 'string') {
          history.apply(tail);
          cache.stagedTail = true;
        }
      }
      cache.size = size;
      cache.version = expected;
    }
    if (prefixes?.some(p => version(localStat(p.file)) !== p.version)) throw new Error('Changed parent');
    const after = fs.fstatSync(fd, { bigint: true });
    if (version(after) !== expected || version(localStat(file)) !== expected) {
      // Preserve progress, never publish stale data. A subsequent read must
      // re-verify the header, file identity and anchor before resuming.
      if (source === fd && after.size > stat.size && version(after) === version(localStat(file)) && cache.anchor === anchor(fd, size)) {
        return null;
      }
      throw new Error('Changed during analysis');
    }
    return history.result(Number(stat.mtimeMs));
  }

  /** @param {Hit} hit */
  function analyze(hit) {
    try {
      const expected = version(localStat(hit.file));
      const fd = fs.openSync(hit.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try { return refresh(fd, hit, expected); }
      finally { fs.closeSync(fd); }
    } catch (_) {
      clear();
      return null;
    }
  }
  return { analyze, clear };
}

module.exports = { createContextAnalyzer };
