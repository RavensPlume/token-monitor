// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** @typedef {(file:string)=>void} Watch */
/** @param {string} name */
function local(name) {
  if (typeof name !== 'string' || !path.isAbsolute(name)) return false;
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(name) || /[:*?"<>|]/.test(name.slice(2)))) return false;
  return !path.relative(name, fs.realpathSync.native(name));
}

/** @param {string} name @param {Watch} watch */
function pointer(name,watch) {
  if (!local(name)) throw new Error('Unexpected Git pointer path');
  watch(name);
  const file = fs.openSync(name,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(file);
    if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid Git pointer');
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(file,bytes,0,bytes.length,0) !== bytes.length) throw new Error('Short Git pointer');
    return bytes.toString('utf8').trim();
  } finally { fs.closeSync(file); }
}

// Read only Git's reciprocal worktree pointers. Never launch Git, follow
// config includes, or treat a matching repository name as identity.
/** @param {string} cwd @param {Watch} watch */
function commonDir(cwd,watch) {
  if (!local(cwd)) return null;
  const git = path.join(cwd,'.git');
  if (!local(git)) return null;
  if (fs.lstatSync(git).isDirectory()) return git;
  const match = /^gitdir: ([^\r\n]+)$/.exec(pointer(git,watch));
  if (!match) return null;
  const admin = path.normalize(match[1]);
  if (path.basename(path.dirname(admin)) !== 'worktrees' || !local(admin)) return null;
  const common = path.dirname(path.dirname(admin));
  if (path.basename(common) !== '.git' || !local(common) ||
      path.resolve(admin,pointer(path.join(admin,'commondir'),watch)) !== common ||
      path.relative(git,path.resolve(admin,pointer(path.join(admin,'gitdir'),watch)))) return null;
  return common;
}

/** @param {string} a @param {string} b @param {Watch} watch */
function sameWorkspace(a,b,watch) {
  if (a === b) return true;
  const first = commonDir(a,watch);
  const second = commonDir(b,watch);
  return !!first && !!second && !path.relative(first,second);
}
module.exports = { sameWorkspace };
