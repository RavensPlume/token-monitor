// @ts-check
'use strict';

const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { createPinnedBindingResolver, fingerprint } = require('./binding');
const { createContextAnalyzer } = require('./analyzer');

const analyzer = createContextAnalyzer();
/** @typedef {NonNullable<ReturnType<typeof createPinnedBindingResolver>>} Source */
/** @typedef {NonNullable<ReturnType<Source['resolve']>>} Hit */
/** @type {Source|null} */
let source = null;
/** @typedef {{hit:Hit,stat:import('node:fs').BigIntStats,checked:number}} Selection */
/** @type {Selection|null} */
let current = null;

function clearAnalysis() {
  analyzer.clear();
  current = null;
}

/** @param {{file:string}} hit */
function statFile(hit) {
  return fs.lstatSync(hit.file, { bigint: true, throwIfNoEntry: false });
}

/** @param {Selection} previous @param {Hit} hit @param {import('node:fs').BigIntStats} stat */
function sameFile(previous, hit, stat) {
  return previous.hit.file === hit.file && previous.hit.nativeSessionId === hit.nativeSessionId
    && (previous.hit === hit || JSON.stringify(previous.hit.prefixes) === JSON.stringify(hit.prefixes))
    && previous.stat.dev === stat.dev && previous.stat.ino === stat.ino && previous.stat.birthtimeNs === stat.birthtimeNs;
}

/** @param {Selection} previous @param {Hit} hit @param {ReturnType<typeof statFile>} stat */
function change(previous, hit, stat) {
  if (!stat || !stat.isFile() || !sameFile(previous, hit, stat)) return 'replace';
  if (stat.size > previous.stat.size) return 'append';
  return stat.size === previous.stat.size && stat.mtimeNs === previous.stat.mtimeNs
    && stat.ctimeNs === previous.stat.ctimeNs ? 'same' : 'replace';
}

function invalidate() {
  clearAnalysis();
  parentPort?.postMessage({ type: 'invalidate' });
}

/**
 * The controller clears on every selection change. An unchanged file only
 * needs a cheap stat between periodic checks for index changes or duplicates.
 * Always re-resolve before reading any content, including after an append.
 * @param {Parameters<Source['resolve']>[0] & {sourceFingerprint?:string,expectedId?:string,expectedProof?:string,confirm?:boolean}} selection
 */
function sample(selection) {
  // No index or header read until main has pinned this source generation.
  // On replacement, retry root discovery only, so restoring the junction works.
  source ??= createPinnedBindingResolver(workerData);
  if (!source) return { type: 'missing' };
  if (!selection.sourceFingerprint) return { type: 'source', fingerprint: source.fingerprint };
  if (selection.sourceFingerprint !== source.fingerprint) {
    clearAnalysis();
    source = null;
    return { type: 'missing' };
  }
  const { resolve } = source;
  const now = performance.now();
  if (current) {
    const state = change(current, current.hit, statFile(current.hit));
    if (state === 'same' && !selection.expectedId && now - current.checked < 5000) {
      const stale = current.hit.prefixes?.some(page => {
        const stat = statFile(page);
        return !stat || fingerprint(stat) !== page.version;
      });
      if (!stale) return { type: 'unchanged' };
    }
    if (state === 'replace') invalidate();
  }
  const resolved = source.resolveWithReason(selection);
  const { hit, reason } = resolved;
  const stat = hit && statFile(hit);
  if (!hit || !stat?.isFile() || (selection.expectedId && hit.nativeSessionId !== selection.expectedId) ||
      (selection.expectedProof && resolved.proof !== selection.expectedProof)) {
    clearAnalysis();
    return { type: 'missing', ...(reason ? { reason } : {}) };
  }
  if (current && change(current, hit, stat) === 'replace') invalidate();
  if (current && change(current, hit, stat) === 'same') {
    current.checked = now;
    return { type: 'unchanged', ...(selection.confirm ? { costProof: resolved.costProof } : {}) };
  }
  const analysis = analyzer.analyze({ ...hit, leafVersion: resolved.leafVersion });
  // An append during a cold read can leave useful verified progress in B3.
  // Keep that progress, withhold the result, and re-resolve on the next poll.
  current = analysis ? { hit, stat, checked: now } : null;
  if (!analysis) {
    const after = statFile(hit);
    if (after && fingerprint(after) === resolved.leafVersion) return { type:'missing', reason:'history-unresolved' };
    return { type: 'retry' };
  }
  // The index or the candidate set can change while tokenizing a long
  // transcript even if the file handle itself remained stable.
  if (current && performance.now() - now > 500) {
    const confirmed = resolve(selection);
    if (!confirmed || change(current, confirmed, statFile(confirmed)) !== 'same') {
      clearAnalysis();
      return { type: 'retry' };
    }
  }
  return { type: 'result', analysis, ...(selection.confirm ? {
    confirmedId: hit.nativeSessionId, confirmedProof: resolved.proof, costProof: resolved.costProof
  } : {}) };
}

parentPort?.on('message', request => {
  if (request.type === 'clear') {
    clearAnalysis();
    // A selection change forgets the title lookup. A miss on the same
    // selection can reuse it until B2 detects an updated index.
    source?.resolve({});
    return;
  }
  try { parentPort?.postMessage(sample(request)); }
  catch (_) {
    clearAnalysis();
    parentPort?.postMessage({ type: 'missing' });
  }
});
