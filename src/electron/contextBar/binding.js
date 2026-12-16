// @ts-check
'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { selectCurrentRollout } = require('./currentRollout');
const { openDb, resolveSqlite } = require('../../shared/sqliteReadOnly');
const { sameWorkspace } = require('./worktree');
const { pageProof } = require('./sessionCost');
const { transcriptSource, read } = require('./transcriptIO');
const { codexSessionHomes, isSafeSessionId } = require('../../shared/sessionFiles');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ROLLOUT = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([\da-f-]+)(?:_([\da-f-]+))?$/i;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_METADATA_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 8 * 1024 * 1024;
const MAX_CANDIDATES = 32;
const MAX_PAGES = 128;
const MAX_HEADER_SUM = 32 * 1024 * 1024;
const MAX_DECODED_SUM = 128 * 1024 * 1024;
const MAX_REPLAY_BYTES = 128 * 1024 * 1024;
const PROJECTLESS_GROUP = digest('临时会话');

/** @typedef {{titleHash:string,projectHash:string,headerVerified?:never,pageVerified?:true}|{titleHash:string,headerVerified:true,projectHash?:never,pageVerified?:never}} Signal */
/** @typedef {{sessionId:string, nativeSessionId?:string, canonicalSessionId?:string, scope?:'session'|'file', proof?:string}} Lock */
/** @typedef {{binding?:Signal|null, lock?:Lock|null}} Request */
/** @typedef {'ambiguous'|'waiting'|'history-unresolved'} BindingReason */
/** @typedef {{hit:Bound,proof:string,costProof:string,leafVersion:string,child:boolean,reason?:never}} Verified */
/** @typedef {Verified|{hit:null,reason?:BindingReason}} Resolution */
class AmbiguousTitle extends Error {}
/** @typedef {{file:string,version:string,start:number,end:number,first:number,limit:number,ancestor?:boolean}} Prefix */
/** @typedef {{mode:'auto'|'locked', file:string, sessionId:string, nativeSessionId:string, prefixes?:Prefix[], leafVersion?:string}} Bound */
/** @typedef {Map<string,{version:string, titleHash:string, ids:Set<string>}>} IndexCache */
/** @typedef {{index:string, dirs:string[], ids:Set<string>, files:string[], forkPages:(id:string)=>(thread:string)=>Page|null, evidence:import('./currentRollout').Evidence}} Group */
/** @typedef {{stamps:[string,string,boolean][], groups:Group[], readPage:(file:string)=>Page}} Discovery */
/** @typedef {{index:string, dirs:string[], aliases:string[],catalogDir:string}} Home */

// A user may relocate either standard session root via a Windows junction.
// Pin only these configured endpoints. Discovery below them never follows links.
/** @param {string} dir */
function localDirectory(dir) {
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(dir)) throw new Error('Non-local home');
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return dir;
  const target = fs.realpathSync.native(dir);
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(target)) throw new Error('Non-local root');
  return target;
}

/** @param {string[]} configured */
function pinRoots(configured) {
  if (configured.length > 32) throw new Error('Home limit');
  const pins = new Map();
  /** @param {string} dir */
  function pin(dir) {
    const target = localDirectory(dir);
    pins.set(dir, target);
    return target;
  }
  const homes = configured.map(dir => {
    const base = pin(dir);
    return {
      index: path.join(base, 'session_index.jsonl'),
      aliases: [...new Set([dir, base])],
      catalogDir: pin(path.join(base,'sqlite')),
      dirs: ['sessions', 'archived_sessions'].map(name => pin(path.join(base, name)))
    };
  });
  function current() {
    for (const [dir, target] of pins) if (localDirectory(dir) !== target) return false;
    return true;
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([...pins])).digest('hex');
  return { homes, current, fingerprint };
}

/** @param {string} key */
function rolloutKey(key) {
  return key.length <= 255 && isSafeSessionId(key) && /^rollout-[\w.-]+$/.test(key);
}

// Match .NET White_Space, including U+0085 and excluding U+FEFF.
/** @param {unknown} value */
function digest(value) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFC').replace(/\p{White_Space}+/gu, ' ').replace(/^ | $/g, '');
  return text ? createHash('sha256').update(text).digest('hex') : '';
}

/** @param {Request} request */
function selection({ binding, lock }) {
  if (lock != null) {
    const id = lock.nativeSessionId ?? lock.canonicalSessionId;
    const key = lock.sessionId;
    if (typeof id !== 'string' || !UUID.test(id)
      || (lock.canonicalSessionId != null && lock.canonicalSessionId !== id)
      || typeof key !== 'string' || (key !== id && !rolloutKey(key))) return null;
    if (lock.scope !== undefined && lock.scope !== 'session' && lock.scope !== 'file') return null;
    if (lock.scope === 'session' && (typeof lock.proof !== 'string' || !DIGEST.test(lock.proof))) return null;
    return { id, sessionId: key, follow: lock.scope === 'session', proof: lock.proof };
  }
  if (!binding || typeof binding.titleHash !== 'string' || !DIGEST.test(binding.titleHash)) return null;
  if (binding.headerVerified === true && !Object.hasOwn(binding, 'projectHash') && !Object.hasOwn(binding, 'pageVerified')) {
    return { titleHash: binding.titleHash, projectHash: null };
  }
  if (Object.hasOwn(binding, 'headerVerified') || typeof binding.projectHash !== 'string' ||
    !DIGEST.test(binding.projectHash)) return null;
  if (Object.hasOwn(binding, 'pageVerified') && binding.pageVerified !== true) return null;
  return { titleHash: binding.titleHash, projectHash: binding.projectHash, pageVerified: binding.pageVerified === true };
}

/** @param {import('node:fs').BigIntStats} stat */
function fingerprint(stat) {
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

/** @param {string} file @param {boolean} directory */
function stamp(file, directory) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return '';
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('Unexpected file type');
  return fingerprint(stat);
}

/** @param {string} file @param {string} version */
function readMetadata(file, version) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    const size = Number(stat.size);
    if (fingerprint(stat) !== version || size > MAX_METADATA_BYTES) throw new Error('Unavailable metadata');
    const bytes = Buffer.alloc(size);
    if (fs.readSync(fd, bytes, 0, size, 0) !== size) throw new Error('Metadata changed');
    return new TextDecoder('utf8', { fatal: true }).decode(bytes);
  } finally { fs.closeSync(fd); }
}

/** @param {string} file @param {string} titleHash @param {string} version */
function indexedIds(file, titleHash, version) {
  const ids = new Set();
  // An append can rename a thread. A broken final row invalidates even a
  // previous match, as the new name or a collision may be in flight.
  for (const line of readMetadata(file, version).split('\n')) {
    if (!line.trim()) continue;
    const { id, thread_name } = JSON.parse(line);
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid index identity');
    if (digest(thread_name) === titleHash) ids.add(id);
    else ids.delete(id);
  }
  return ids;
}

// Legacy desktop builds stored virtual membership in JSON.
/** @param {Discovery} snapshot @param {string} index @param {string} id */
function projectless(snapshot, index, id) {
  const file = path.join(path.dirname(index), '.codex-global-state.json');
  const version = stamp(file, false);
  if (!version) return false;
  snapshot.stamps.push([file, version, false]);
  const ids = JSON.parse(readMetadata(file, version))?.['projectless-thread-ids'];
  return Array.isArray(ids) && ids.includes(id);
}

// A real project can have the same label as the virtual group. Use only the
// selected thread's own home and a single snapshot of its global settings.
// No database value becomes a path to open. Recheck file stamps before use.
/** @param {Discovery} snapshot @param {string} index @param {string} id
 * @param {string} projectHash @param {boolean} pageVerified */
function matchesMovedProject(snapshot, index, id, projectHash, pageVerified) {
  const virtual = projectHash === PROJECTLESS_GROUP;
  if (!virtual && !pageVerified) return false;
  const file = path.join(path.dirname(index), '.codex-global-state.sqlite');
  const version = stamp(file, false);
  snapshot.stamps.push([file, version, false]);
  if (!version) return virtual ? projectless(snapshot, index, id) : pageVerified;
  const sqlite = resolveSqlite({});
  if (!sqlite || path.relative(file, fs.realpathSync.native(file))) return false;
  for (const suffix of ['-wal', '-journal']) {
    snapshot.stamps.push([file + suffix, stamp(file + suffix, false), false]);
  }
  stamp(file + '-shm', false);
  const db = openDb(file, sqlite);
  try {
    const rows = db.prepare(`SELECT key,
      CASE WHEN length(CAST(value AS BLOB)) <= ? THEN value END AS value
      FROM settings WHERE scope = 'global'
      AND key IN ('thread-project-assignments', 'local-projects', 'projectless-thread-ids') LIMIT 4`)
      .all(MAX_METADATA_BYTES);
    /** @type {Map<string, any>} */
    const values = new Map();
    for (const row of rows) {
      if (typeof row.key !== 'string' || typeof row.value !== 'string' || values.has(row.key)) return false;
      values.set(row.key, JSON.parse(row.value));
    }
    const ungrouped = values.has('projectless-thread-ids') ? values.get('projectless-thread-ids') : [];
    const assignments = values.has('thread-project-assignments') ? values.get('thread-project-assignments') : {};
    if (!Array.isArray(ungrouped) || !assignments || typeof assignments !== 'object' || Array.isArray(assignments)) return false;
    if (ungrouped.includes(id)) return virtual && !Object.hasOwn(assignments, id);
    if (!Object.hasOwn(assignments, id)) return !virtual && pageVerified;
    const assigned = assignments[id];
    const key = assigned?.projectId;
    const projects = values.get('local-projects');
    if (!pageVerified || assigned?.projectKind !== 'local' || typeof key !== 'string' || !key ||
        !projects || typeof projects !== 'object' || Array.isArray(projects) || !Object.hasOwn(projects, key)) return false;
    const project = projects[key];
    if (project?.id !== key || digest(project.name) !== projectHash) return false;
    if (Object.keys(projects).some(other =>
      other !== key && digest(projects[other]?.name) === projectHash)) return false;
    return Array.isArray(project.rootPaths) && project.rootPaths.length > 0 &&
      project.rootPaths.every((/** @type {unknown} */ root) =>
        typeof root === 'string' && !root.includes('\0') && path.win32.isAbsolute(root));
  } finally { db.close(); }
}

/**
 * The shared detail resolver deliberately picks the first file. Here a second
 * file/root or an incomplete search must never silently pick a winner.
 * Only reuse metadata after checking file fingerprints. Directory timestamps cannot establish
 * that a newly added duplicate is absent, even for a previous positive hit.
 * @param {Home[]} homes
 * @param {NonNullable<ReturnType<typeof selection>>} target
 * @param {IndexCache} cache
 * @param {Map<string,Page>} cachedPages
 * @returns {Discovery}
 */
function discover(homes, target, cache, cachedPages) {
  /** @type {Discovery} */
  const snapshot = { stamps: [], groups: [], readPage: readVerified };
  let entriesLeft = 100_000;
  let candidatesLeft = MAX_PAGES;
  let headersLeft = MAX_HEADER_SUM, decodedLeft = MAX_DECODED_SUM;
  /** @param {string} file */
  function readVerified(file) {
    const cached = cachedPages.get(file);
    const reusable = cached && cached.version === stamp(file,false);
    const page = reusable ? cached : header(file);
    if ((headersLeft -= page.start) < 0) throw new Error('Header budget exceeded');
    if (file.endsWith('.zst') && (decodedLeft -= page.size) < 0) throw new Error('Decode budget exceeded');
    if (file.endsWith('.zst') || snapshot.groups.some(g=>g.files.length > MAX_CANDIDATES)) {
      if (cachedPages.size >= MAX_PAGES && !cached) cachedPages.clear();
      cachedPages.set(file,page);
    }
    snapshot.stamps.push([file,page.version,false]);
    return page;
  }
  for (const { index, dirs, aliases, catalogDir } of homes) {
    /** @type {Set<string>} */
    let ids;
    if (target.id !== undefined) ids = new Set([target.id]);
    else {
      const version = stamp(index, false);
      snapshot.stamps.push([index, version, false]);
      if (!version) continue;
      const { titleHash } = target;
      const cached = cache.get(index);
      if (cached?.version === version && cached.titleHash === titleHash) ids = cached.ids;
      else {
        ids = indexedIds(index, titleHash, version);
        if (ids.size > MAX_CANDIDATES) throw new AmbiguousTitle();
        cache.set(index, { version, titleHash, ids });
      }
      if (!ids.size) continue;
      // A moved thread keeps its original cwd. Even the one candidate
      // matching the displayed project can therefore be the wrong one.
      if (ids.size !== 1 || snapshot.groups.length) throw new AmbiguousTitle();
    }
    const hints = [...ids];
    /** @type {string[]} */
    const files = [];
    snapshot.groups.push({ index, dirs, ids, files, forkPages, evidence: {
      home: path.dirname(index), catalogDir, dirs, aliases, watch(file) { snapshot.stamps.push([file, stamp(file, false), false]); }
    } });

    /** @param {string} dir @param {number} depth @param {string[]} matches @param {string} [parentId] */
    function visit(dir, depth, matches, parentId) {
      if (depth > 32 || snapshot.stamps.length >= 1024) throw new Error('Directory limit');
      const version = stamp(dir, true);
      snapshot.stamps.push([dir, version, true]);
      if (!version) return;
      const handle = fs.opendirSync(dir, { bufferSize: 128 });
      try {
        for (let entry; (entry = handle.readSync());) {
          if (--entriesLeft < 0) throw new Error('Entry limit');
          if (entry.isDirectory()) visit(path.join(dir, entry.name), depth + 1, matches, parentId);
          else if (entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name)) {
            const key = entry.name.replace(/\.jsonl(?:\.zst)?$/, '');
            const match = parentId ? key === parentId || (rolloutKey(key) && key.includes(parentId))
              : target.sessionId && !target.follow ? key === target.sessionId
              : ids.has(key) || (rolloutKey(key) && hints.some(id => key.includes(id)));
            if (!match) continue;
            if (--candidatesLeft < 0) throw new Error('File limit');
            matches.push(path.join(dir, entry.name));
          }
        }
      } finally { handle.closeSync(); }
    }
    // Enumerate the parent session once, under the same roots and limits.
    // Only open headers on the path explicitly referenced by the fork.
    /** @param {string} parentId */
    function forkPages(parentId) {
      /** @type {string[]} */
      const matches = [];
      for (const dir of dirs) visit(dir, 0, matches, parentId);
      /** @param {string} thread */
      return function readPage(thread) {
        const files = matches.filter(file => path.basename(file).replace(/\.jsonl(?:\.zst)?$/, '').endsWith(thread));
        if (files.length !== 1) return null;
        return readVerified(files[0]);
      };
    }
    for (const dir of dirs) visit(dir, 0, files);
  }
  return snapshot;
}

/** @param {Discovery} snapshot */
function unchanged(snapshot) {
  for (const [file, version, directory] of snapshot.stamps) {
    if (stamp(file, directory) !== version) return false;
  }
  return true;
}

// Decode only the first bounded line. Discard instructions and any read-ahead.
/** @param {string} file */
function header(file) {
  const version = stamp(file, false);
  if (!version) throw new Error('Missing transcript');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (fingerprint(stat) !== version) throw new Error('Transcript changed');
    const sourceFile = transcriptSource(file, fd);
    const size = typeof sourceFile === 'number' ? Number(stat.size) : sourceFile.length;
    const chunks = [];
    for (let pos = 0; pos < Math.min(size,MAX_HEADER_BYTES);) {
      const length = Math.min(16 * 1024, MAX_HEADER_BYTES - pos, size - pos);
      const buffer = read(sourceFile,pos,length);
      const end = buffer.subarray(0, length).indexOf(10);
      chunks.push(buffer.subarray(0, end < 0 ? length : end));
      if (end >= 0) {
        const row = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (row?.type !== 'session_meta' || typeof row.payload?.id !== 'string' || stamp(file, false) !== version) break;
        const { id, cwd, source, thread_source, session_id, history_mode, history_base,
          creator_user_id, creator_account_id, account_scoped, forked_from_id, forked_from_ordinal_exclusive } = row.payload;
        if (history_mode === 'paginated' && session_id !== id) throw new Error('Inconsistent paginated identity');
        // Keep only identity and range metadata while grouping candidates.
        return {
          file, version, start: pos + end + 1, size, verifiedEnd: -1,
          sessionId: path.basename(file).replace(/\.jsonl(?:\.zst)?$/, ''), id: /** @type {string} */ (id), cwd,
          child: source === 'subagent' || !!source?.subagent || thread_source === 'subagent',
          paginated: history_mode === 'paginated' && session_id === id,
          origin: JSON.stringify([creator_user_id, creator_account_id, account_scoped, source]),
          threadSource: thread_source, fork: forked_from_id, forkOrdinal: forked_from_ordinal_exclusive,
          base: history_base
        };
      }
      pos += length;
    }
    throw new Error('Missing complete session header');
  } finally { fs.closeSync(fd); }
}

/** @typedef {ReturnType<typeof header>} Page */

/** @param {Page} page @param {number} end */
function completePrefix(page, end) {
  if (!Number.isSafeInteger(end) || end < page.start || end > page.size) return false;
  if (page.verifiedEnd === end) return true;
  const fd = fs.openSync(page.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (fingerprint(fs.fstatSync(fd, { bigint: true })) !== page.version ||
        read(transcriptSource(page.file,fd),end-1,1)[0] !== 10) return false;
    page.verifiedEnd = end;
    return true;
  } finally { fs.closeSync(fd); }
}

/** @param {Page} page @param {number} end @param {number} limit @returns {Prefix} */
function prefix(page,end,limit) {
  const first = (page.base?.end_ordinal_exclusive ?? 0) + 1;
  if (!Number.isSafeInteger(first) || first > limit) throw new Error('Invalid page interval');
  return {file:page.file,version:page.version,start:page.start,end,first,limit};
}

// Each fork can stop in the immediate parent or inside a range that the
// parent itself inherited. Keep ownership and cutoff checks at every hop.
/** @typedef {{thread:string,page:Page,end:number,ordinal:number}} Range */
/** @param {Page} root @param {Set<string>} seen @param {Group['forkPages']} forkPages
 * @param {Group['evidence']} evidence @returns {Range[] | null} */
function inheritedRanges(root, seen, forkPages, evidence) {
  const fork = root.fork;
  if (typeof fork !== 'string' || !UUID.test(fork) || seen.has(fork) ||
      !Number.isSafeInteger(root.forkOrdinal) || root.forkOrdinal < 0 ||
      root.forkOrdinal !== root.base.end_ordinal_exclusive) return null;
  const lookup = forkPages(fork);
  const origin = lookup(fork);
  if (!origin || origin.id !== fork || !origin.paginated || origin.child || origin.origin !== root.origin ||
      (origin.sessionId !== fork && ROLLOUT.exec(origin.sessionId)?.[1] !== fork) ||
      ROLLOUT.exec(origin.sessionId)?.[2] ||
      !(origin.threadSource === root.threadSource ||
        (root.threadSource === 'user' && origin.threadSource === 'agent_created_thread')) ||
      !sameWorkspace(origin.cwd, root.cwd, evidence.watch)) return null;
  seen.add(fork);
  /** @type {Range[]} */
  const local = [];
  let edge = root.base;
  for (;;) {
    const thread = edge.thread_id;
    if (typeof thread !== 'string' || !UUID.test(thread) || (thread !== fork && seen.has(thread))) return null;
    /** @type {Page|null} */
    const parent = thread === fork ? origin : lookup(thread);
    if (!parent) {
      if (!origin.base || local.length) return null;
      const earlier = inheritedRanges(origin, seen, forkPages, evidence);
      if (!earlier) return null;
      const index = earlier.findIndex(range => range.thread === thread);
      const range = earlier[index];
      const end = edge.end_byte_offset;
      if (!range || (index > 0 && edge.end_ordinal_exclusive <= earlier[index-1].ordinal) ||
          edge.end_ordinal_exclusive > range.ordinal || end > range.end ||
          (edge.end_ordinal_exclusive === range.ordinal) !== (end === range.end) ||
          !completePrefix(range.page, end)) return null;
      return [...earlier.slice(0,index), { ...range, end, ordinal:edge.end_ordinal_exclusive }];
    }
    if (parent.id !== fork || !parent.paginated || parent.child || parent.origin !== origin.origin ||
        parent.cwd !== origin.cwd || parent.threadSource !== origin.threadSource || parent.fork !== origin.fork ||
        parent.forkOrdinal !== origin.forkOrdinal) return null;
    const end = edge.end_byte_offset;
    if (!completePrefix(parent, end)) return null;
    local.push({ thread, page:parent, end, ordinal:edge.end_ordinal_exclusive });
    if (thread === fork) break;
    seen.add(thread);
    const match = ROLLOUT.exec(parent.sessionId);
    if (!match || match[1] !== fork || match[2] !== thread || !parent.base ||
        !Number.isSafeInteger(parent.base.end_ordinal_exclusive) || parent.base.end_ordinal_exclusive < 0 ||
        parent.base.end_ordinal_exclusive > edge.end_ordinal_exclusive) return null;
    edge = parent.base;
  }
  if (origin.base && origin.base.end_ordinal_exclusive >= edge.end_ordinal_exclusive) return null;
  const earlier = origin.base ? inheritedRanges(origin, seen, forkPages, evidence) : [];
  return earlier && earlier.concat(local.reverse());
}

// A paginated rollout keeps the session UUID in its header and adds the
// page's thread UUID after an underscore in its filename. Only accept a
// single fully linked chain. Neither file order nor mtime establishes a tip.
/** @param {Page[]} pages @param {Group['forkPages']} forkPages @param {Group['evidence']} evidence @returns {Bound|null} */
function autoSession(pages, forkPages, evidence) {
  const first = pages[0];
  const id = first.id;
  const selected = first.paginated ? selectCurrentRollout(pages, evidence) : undefined;
  if (selected === null) return null;
  if (pages.length === 1 && first.base == null && !ROLLOUT.exec(first.sessionId)?.[2]) {
    return { mode: 'auto', file: first.file, sessionId: first.sessionId, nativeSessionId: id };
  }
  /** @type {Map<string,Page>} */
  const byThread = new Map();
  /** @type {Set<string>} */
  const parents = new Set();
  for (const page of pages) {
    const match = ROLLOUT.exec(page.sessionId);
    if (!page.paginated || page.child || page.cwd !== first.cwd || page.origin !== first.origin ||
        page.threadSource !== first.threadSource || page.fork !== first.fork ||
        !match || match[1] !== id) return null;
    const thread = match[2] ?? id;
    if (!UUID.test(thread) || byThread.has(thread)) return null;
    byThread.set(thread, page);
    if (match[2] && thread === id) return null;
    if (page.base != null) {
      const parent = page.base.thread_id;
      if (typeof parent !== 'string' || !UUID.test(parent) || !Number.isSafeInteger(page.base.end_ordinal_exclusive)
          || page.base.end_ordinal_exclusive < 0) return null;
      parents.add(parent);
    }
  }
  const tips = [...byThread].filter(([thread])=>!parents.has(thread));
  const tip = selected ?? (tips.length === 1 ? tips[0][1] : null);
  if (!tip || !tips.some(([,p])=>p===tip)) return null;
  /** @type {Prefix[]} */
  const prefixes = [];
  let root = tip;
  const seen = new Set([root]);
  while (root.base != null && byThread.has(root.base.thread_id)) {
    const parent = byThread.get(root.base.thread_id);
    const end = root.base.end_byte_offset;
    if (!parent || seen.has(parent) || parent.forkOrdinal !== root.forkOrdinal || !completePrefix(parent,end) ||
        (parent.base && parent.base.end_ordinal_exclusive > root.base.end_ordinal_exclusive)) return null;
    seen.add(parent);
    prefixes.push(prefix(parent,end,root.base.end_ordinal_exclusive));
    root = parent;
  }
  if (!selected && (seen.size !== pages.length || ROLLOUT.exec(root.sessionId)?.[2])) return null;
  prefixes.reverse();
  // An explicit fork owns a different session UUID. Never follow its
  // parent's later pages or accept a bare history_base as proof of a fork.
  if (root.base != null) {
    const inherited = inheritedRanges(root, new Set(byThread.keys()), forkPages, evidence);
    if (!inherited) return null;
    prefixes.unshift(...inherited.map(({page,end,ordinal})=>({ ...prefix(page,end,ordinal), ancestor: true })));
  }
  return { mode:'auto',file:tip.file,sessionId:tip.sessionId,nativeSessionId:id,
    prefixes,leafVersion:tip.version };
}

/** @param {Discovery} snapshot @param {NonNullable<ReturnType<typeof selection>>} target @returns {Verified|null} */
function verify(snapshot, target) {
  /** @type {Verified|null} */
  let result = null;
  const seen = new Set();
  for (const { index, dirs, ids, files, forkPages, evidence } of snapshot.groups) {
    /** @type {Map<string,Page[]>} */
    const grouped = new Map();
    for (const file of files) {
      const page = snapshot.readPage(file);
      // A later candidate can race a rewrite of an earlier one, including a
      // nonmatching project which may have become a duplicate in the meantime.
      if (!ids.has(page.id) || seen.has(page.id)) return null;
      const pages = grouped.get(page.id) ?? [];
      pages.push(page);
      grouped.set(page.id, pages);
    }
    if (!target.id && grouped.size !== ids.size) return null;
    for (const [id, pages] of grouped) {
      seen.add(id);
      const { file, sessionId, cwd, child } = pages[0];
      const proof = createHash('sha256').update(JSON.stringify([index, dirs, evidence.catalogDir, id,
        pages[0].origin, pages[0].threadSource])).digest('hex');
      if (target.follow && target.proof !== proof) return null;
      if (target.id && !target.follow) {
        if (result || pages.length !== 1) return null;
        result = { hit: { mode: 'locked', file, sessionId, nativeSessionId: id }, proof, child,
          costProof: pageProof([sessionId]), leafVersion: pages[0].version };
        continue;
      }
      if (target.follow && !pages.some(p => p.sessionId === target.sessionId)) return null;
      if (!sessionId.includes(id) || typeof cwd !== 'string' || !path.win32.isAbsolute(cwd)) return null;
      if (child && pages.length === 1) continue;
      if (!target.id && target.projectHash !== null && digest(path.win32.basename(cwd)) !== target.projectHash) {
        if (snapshot.groups.length !== 1 || ids.size !== 1 ||
            !matchesMovedProject(snapshot, index, id, target.projectHash, target.pageVerified === true)) continue;
      }
      const candidate = autoSession(pages, forkPages, evidence);
      if (!candidate) throw new Error('History not verified');
      const leaf = pages.find(p => p.file === candidate.file);
      const inherited = candidate.prefixes?.reduce((sum,p)=>sum+p.end-p.start,0) ?? 0;
      if (!leaf || inherited + leaf.size - leaf.start > MAX_REPLAY_BYTES) throw new Error('Replay budget exceeded');
      if (result) return null;
      result = { hit: target.follow ? { ...candidate, mode: 'locked' } : candidate,
        proof, child, costProof: pageProof(pages.map(p => p.sessionId)), leafVersion: leaf.version };
    }
  }
  return result;
}

/**
 * Worker only. Configure trusted homes once per local source. The caller owns
 * foreground/generation checks, lock lifetime and invalidation on source change.
 * Never send the resolved path to a renderer. Recheck the ID on analyzer open.
 * @param {{homeDir?:string,env?:NodeJS.ProcessEnv,customScanPaths?:object}} [options]
 * @returns {{fingerprint:string,resolve:(request:Request)=>Bound|null,resolveWithReason:(request:Request)=>Resolution}|null}
 */
function createPinnedBindingResolver(options = {}) {
  /** @type {ReturnType<typeof pinRoots>} */
  let roots;
  try { roots = pinRoots(codexSessionHomes(options)); }
  catch (_) { return null; }
  /** @type {IndexCache} */
  const cache = new Map();
  /** @type {Map<string,Page>} */
  const cachedPages = new Map();
  /** @param {Request} request @returns {Resolution} */
  function resolveWithReason(request) {
    try {
      const target = selection(request);
      if (!target || !roots.current()) {
        cache.clear();
        cachedPages.clear();
        return { hit: null };
      }
      const snapshot = discover(roots.homes, target, cache, cachedPages);
      const result = verify(snapshot, target);
      // An unmatched title in another home can hide a copy of this same
      // accounting key. Keep the verified context, but withhold its price.
      if (result && !target.id && roots.homes.length > 1) {
        const others = roots.homes.filter(home => !snapshot.groups.some(group => group.index === home.index));
        try {
          const { nativeSessionId: id, sessionId } = result.hit;
          const copies = discover(others, { id, sessionId, follow: true, proof: result.proof }, cache, cachedPages);
          if (copies.groups.some(group => group.files.length) || !unchanged(copies)) result.costProof = '';
        } catch { result.costProof = ''; }
      }
      if (roots.current() && unchanged(snapshot)) {
        if (result) return result;
        if (!target.id && !snapshot.groups.some(g => g.files.length)) return { hit: null, reason: 'waiting' };
        return { hit: null };
      }
    } catch (error) {
      cache.clear();
      return { hit: null, reason: error instanceof AmbiguousTitle ? 'ambiguous' : 'history-unresolved' };
    }
    cache.clear();
    return { hit: null, reason: 'waiting' };
  }
  return { fingerprint: roots.fingerprint, resolveWithReason, resolve: request => resolveWithReason(request).hit };
}

/** @param {Parameters<typeof createPinnedBindingResolver>[0]} [options] */
function createBindingResolver(options = {}) {
  return createPinnedBindingResolver(options)?.resolve ?? (() => null);
}

module.exports = { createBindingResolver, createPinnedBindingResolver, fingerprint };
