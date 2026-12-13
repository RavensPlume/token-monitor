// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { openDb, resolveSqlite } = require('../../shared/sqliteReadOnly');
const { discoverDbPaths } = require('../../shared/providers/codex/sessionMetadata');

/** @typedef {import('./binding').Page} Page */
/** @typedef {{home:string,catalogDir:string,aliases:string[],dirs:string[],watch:(file:string)=>void}} Evidence */

// No query result is used as a path to open. Reconstruct permitted aliases
// from the pinned directory and the already-enumerated file instead.
/** @param {Page} page @param {string} value @param {Evidence} evidence */
function matches(page, value, { aliases, dirs }) {
  if (!path.isAbsolute(value) || value.includes('\0')) return false;
  const target = process.platform === 'win32' ? value.replace(/^\\\\\?\\(?=[a-z]:)/i, '') : value;
  // An explicitly selected compressed file must exist. The reverse is
  // allowed when a catalog still refers to the original uncompressed name.
  const same = (/** @type {string} */ name) => path.relative(name, target) === '' ||
    (name.endsWith('.jsonl.zst') && path.relative(name.slice(0,-4),target) === '');
  if (same(page.file)) return true;
  return dirs.some((dir, index) => {
    const rel = path.relative(dir, page.file);
    if (path.isAbsolute(rel) || rel.startsWith('..')) return false;
    return aliases.some(home => same(path.join(home, index ? 'archived_sessions' : 'sessions', rel)));
  });
}

// undefined = no paginated catalog row. null = conflicting evidence.
/** @param {Page[]} pages @param {Evidence} evidence @returns {Page|null|undefined} */
function selectCurrentRollout(pages, evidence) {
  const sqlite = resolveSqlite({});
  if (!sqlite) return undefined;
  const { home, catalogDir } = evidence;
  const sub = path.join(home, 'sqlite');
  let failed = false;
  const files = discoverDbPaths({codexHome:home,useEnvRoot:false,
    readdirSync: (/** @type {string} */ dir) => {
      try { return fs.readdirSync(dir === sub ? catalogDir : dir); }
      catch (err) {
        if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') failed = true;
        return [];
      }
    }
  }).map((/** @type {string} */ file)=>path.dirname(file) === sub ? path.join(catalogDir,path.basename(file)) : file);
  if (failed || files.length > 8) return null;
  let selected;
  for (const file of files) {
    if (path.relative(file,fs.realpathSync.native(file)) || !fs.lstatSync(file).isFile()) return null;
    for (const suffix of ['', '-wal', '-journal']) evidence.watch(file + suffix);
    const shm = fs.lstatSync(file+'-shm', {throwIfNoEntry:false});
    if (shm && !shm.isFile()) return null;
    const db = openDb(file, sqlite);
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map((/** @type {any} */ r) => r.name));
      if (!columns.has('history_mode') || !columns.has('rollout_path') || !columns.has('id')) continue;
      const fields = ['history_mode','rollout_path','creator_user_id','creator_account_id'].filter(k=>columns.has(k));
      const row = db.prepare(`SELECT ${fields.join(',')} FROM threads WHERE id=?`).get(pages[0].id);
      if (!row) continue;
      if (row.history_mode !== 'paginated' || typeof row.rollout_path !== 'string') return null;
      const hits = pages.filter(p => matches(p, row.rollout_path, evidence));
      if (hits.length !== 1 || (selected && selected !== hits[0])) return null;
      selected = hits[0];
      const [user, account] = JSON.parse(selected.origin);
      if ((row.creator_user_id != null && row.creator_user_id !== user) ||
          (row.creator_account_id != null && row.creator_account_id !== account)) return null;
    } finally { db.close(); }
  }
  return selected;
}

module.exports = { selectCurrentRollout };
