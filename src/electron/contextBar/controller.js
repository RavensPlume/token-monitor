// @ts-check
'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { followForeground } = require('./foreground');

/** @typedef {NonNullable<Parameters<Parameters<typeof followForeground>[1]>[0]>} Frame */
/** @typedef {NonNullable<ReturnType<ReturnType<typeof import('./analyzer').createContextAnalyzer>['analyze']>>} Analysis */
/** @typedef {import('./binding').Lock} Lock */
/** @typedef {{enabled:boolean,sourceKey?:string|number,customScanPaths?:{codex?:string[]},manual?:boolean,followWindow?:boolean}} Config */
/** @typedef {Analysis['status']|'loading'|'unbound'|'lock-missing'|'error'} Status */
/**
 * @typedef {{visible:false}|{
 *   visible:true,dpi:number,rect:Frame['rect'],anchor:Frame['anchor'],layer?:{windowId:string,background:boolean},
 *   mode:'auto'|'locked',lockSuffix:string|null,status:Status,analysis:Analysis|null,bindingReason?:import('./binding').BindingReason
 * }} State
 */

/** @param {string[]} homes */
function createWorker(homes) {
  return new Worker(path.join(__dirname, 'analysisWorker.js'), {
    workerData: { customScanPaths: { codex: homes } }
  });
}

/**
 * Main only. Supply trusted local roots and change sourceKey whenever the
 * device, account or privacy context changes. Reconfiguration of either
 * source clears the in-memory lock. Geometry is in physical screen pixels.
 * @param {{
 *   electron:Parameters<typeof followForeground>[0],onState:(state:State)=>void,
 *   platform?:NodeJS.Platform,launch?:Parameters<typeof followForeground>[2],
 *   startWorker?:typeof createWorker, backgroundVisible?:(frame:Frame)=>boolean, estimateCost?:(id:string,proof:string)=>string|null
 * }} options
 */
function createContextBarController({ electron, onState, platform = process.platform, launch, startWorker = createWorker, estimateCost,
  backgroundVisible = () => false }) {
  /** @type {(()=>void)|null} */
  let stop = null;
  /** @type {string[]} */
  let homes = [];
  /** @type {Config['sourceKey']} */
  let sourceKey;
  // Scope the pin to the source, independently of worker lifetime or focus.
  let sourceFingerprint = '';
  /** @type {(Lock & {nativeSessionId:string})|null} */
  let lock = null;
  /** @type {Frame|null} */
  let frame = null;
  /** @type {Worker|null} */
  let worker = null;
  /** @type {NodeJS.Timeout|undefined} */
  let timer;
  /** @type {Analysis|null} */
  let analysis = null;
  /** @type {Status} */
  let status = 'unbound';
  /** @type {import('./binding').BindingReason | undefined} */
  let bindingReason;
  let lastState = '';
  let target = '';
  let busy = false;
  let manual = false;
  let followWindow = false;
  let foregroundSelection = '';
  // Never publish this native identity. The background may only continue
  // reading the exact transcript previously resolved in the foreground.
  let confirmedId = '';
  let confirmedProof = '';
  let costId = '';
  let costProof = '';
  let disposed = false;
  let retryDelay = 2000;

  function getLockSuffix() {
    return lock?.nativeSessionId.slice(-8) ?? null;
  }

  // Keep the verified identity in main. Re-read the local estimate on demand
  // since the collector can catch up after the last transcript append.
  function getSessionCost() {
    if (!analysis || !costId || !costProof || !estimateCost || (lock && lock.nativeSessionId !== costId)) return null;
    return estimateCost(costId, costProof);
  }

  function publish() {
    /** @type {State} */
    const state = frame && target && (!frame.background || analysis) ? {
      visible: true, dpi: frame.dpi, rect: frame.rect, anchor: frame.anchor,
      ...(followWindow ? { layer: { windowId: frame.windowId, background: frame.background } } : {}),
      mode: lock ? 'locked' : 'auto', lockSuffix: getLockSuffix(), status, analysis,
      ...(!analysis && bindingReason ? { bindingReason } : {})
    } : { visible: false };
    const key = JSON.stringify(state);
    if (lastState !== key) {
      lastState = key;
      onState(state);
    }
  }

  function terminate() {
    const previous = worker;
    worker = null;
    busy = false;
    if (previous) void previous.terminate().catch(() => {});
  }

  function failure() {
    clearTimeout(timer);
    terminate();
    if (!target || (!lock && !frame?.binding)) return;
    analysis = null;
    status = 'error';
    bindingReason = undefined;
    timer = setTimeout(poll, retryDelay);
    retryDelay = Math.min(60000, retryDelay * 2);
    publish();
  }

  /** @param {{type:string,analysis?:Analysis,fingerprint?:string,confirmedId?:string,confirmedProof?:string,costProof?:string,reason?:string}} message */
  function receive(message) {
    if (!busy) return;
    if (message.type === 'source') {
      if (sourceFingerprint || !message.fingerprint || !/^[a-f0-9]{64}$/.test(message.fingerprint)) return failure();
      sourceFingerprint = message.fingerprint;
      clearTimeout(timer);
      poll();
      return;
    }
    if (message.type !== 'unchanged') bindingReason = undefined;
    if (message.type === 'invalidate') {
      status = 'loading';
      analysis = null;
      publish();
      return;
    }
    if (message.type === 'result' && message.analysis) {
      if (followWindow && !lock) {
        if (frame?.background && (message.confirmedId !== confirmedId || message.confirmedProof !== confirmedProof)) {
          terminate();
          update(null);
          return;
        }
        if (!frame?.background) {
          confirmedId = message.confirmedId || '';
          confirmedProof = message.confirmedProof || '';
        }
      }
      costId = message.confirmedId || '';
      costProof = message.costProof || '';
      analysis = message.analysis;
      status = analysis.status;
    } else if (message.type === 'missing' || message.type === 'retry') {
      analysis = null;
      status = message.type === 'retry' ? 'loading' : lock ? 'lock-missing' : 'unbound';
      if (message.type === 'missing' && (message.reason === 'ambiguous' ||
          message.reason === 'waiting' || message.reason === 'history-unresolved')) bindingReason = message.reason;
    } else if (message.type !== 'unchanged') return failure();
    else if (message.costProof !== undefined) costProof = message.costProof;

    busy = false;
    retryDelay = 2000;
    clearTimeout(timer);
    timer = setTimeout(poll, message.type === 'missing' ? 3000 : frame?.background ? 2000 : 1000);
    publish();
  }

  function poll() {
    if (!frame || !target || (!lock && !frame.binding)) return;
    try {
      if (!worker) {
        const active = startWorker(homes);
        worker = active;
        const failed = () => { if (worker === active) failure(); };
        active.on('error', failed);
        active.on('messageerror', failed);
        active.once('exit', failed);
        active.on('message', message => { if (worker === active) receive(message); });
      }
      busy = true;
      timer = setTimeout(failure, 30000);
      worker.postMessage({ type: 'sample', binding: lock ? null : frame.binding, lock, sourceFingerprint,
        ...(estimateCost || (followWindow && !lock) ? { confirm: true } : {}),
        ...(frame.background && !lock ? { expectedId: confirmedId, expectedProof: confirmedProof } : {}) });
    } catch (_) { failure(); }
  }

  // No queue builds up behind the tokenizer. An in-flight worker belongs to
  // exactly one selection; detach it before publishing any new selection.
  // An idle worker can keep its vocabulary, but must forget the old history.
  function resetSelection() {
    clearTimeout(timer);
    if (busy) terminate();
    else if (worker) {
      try { worker.postMessage({ type: 'clear' }); } catch (_) { terminate(); }
    }
    target = '';
    costId = costProof = '';
    bindingReason = undefined;
    analysis = null;
    publish();
  }

  /** @param {Frame|null} next @param {boolean} [failed] */
  function update(next, failed = false) {
    if (failed) foregroundSelection = confirmedId = '';
    if (next) {
      const identity = next.binding ? JSON.stringify([next.windowId, next.binding]) : '';
      if (next.background) {
        if (!followWindow || !identity || identity !== foregroundSelection ||
          (!lock && (!confirmedId || !confirmedProof)) || !backgroundVisible(next)) next = null;
      } else if (followWindow) {
        if (foregroundSelection !== identity) confirmedId = '';
        foregroundSelection = identity;
      }
    }
    frame = next;
    if (failed) {
      clearTimeout(timer);
      terminate();
    }
    const key = frame && (frame.anchor || manual) ? JSON.stringify([frame.windowId, lock ?? frame.binding]) : '';
    if (key !== target) {
      resetSelection();
      target = key;
      if (target && (lock || frame?.binding)) {
        status = 'loading';
        timer = setTimeout(poll, 150);
      } else {
        status = 'unbound';
        if (worker) timer = setTimeout(terminate, 30000);
      }
    }
    publish();
  }

  function shutdown() {
    stop?.();
    stop = null;
    clearTimeout(timer);
    terminate();
    lock = null;
    frame = null;
    foregroundSelection = confirmedId = '';
    homes = [];
    sourceKey = undefined;
    sourceFingerprint = '';
    retryDelay = 2000;
    resetSelection();
  }

  /** @param {Config} config */
  function configure(config) {
    if (disposed) return;
    const paths = config.customScanPaths?.codex ?? [];
    const enabled = config.enabled === true && platform === 'win32';
    if (stop && (!enabled || sourceKey !== config.sourceKey || JSON.stringify(paths) !== JSON.stringify(homes))) shutdown();
    if (!enabled) return;
    manual = config.manual === true;
    if (followWindow !== (config.followWindow === true)) {
      followWindow = config.followWindow === true;
      stop?.();
      stop = null;
      foregroundSelection = confirmedId = '';
      update(null);
    }
    if (!stop) {
      homes = [...paths];
      sourceKey = config.sourceKey;
      stop = followForeground(electron, update, launch, followWindow);
    } else update(frame);
  }

  /**
   * Only accept a host-verified local Codex detail, never a renderer path.
   * The worker independently checks the file key and header on resolution.
   * @param {Lock|null} next
   */
  function setLock(next) {
    if (!stop || disposed) return false;
    if (next === null) lock = null;
    else {
      if (!next || typeof next !== 'object') return false;
      const id = next.nativeSessionId ?? next.canonicalSessionId;
      const key = next.sessionId;
      if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
        || (next.canonicalSessionId != null && next.canonicalSessionId !== id)
        || typeof key !== 'string' || key.length > 255 || (key !== id && !/^rollout-[\w.-]+$/.test(key))) return false;
      if (next.scope !== undefined && next.scope !== 'session' && next.scope !== 'file') return false;
      if (next.scope === 'session' && (!next.proof || !/^[a-f0-9]{64}$/.test(next.proof))) return false;
      lock = { sessionId: key, nativeSessionId: id, ...(next.scope ? { scope: next.scope, proof: next.proof } : {}) };
    }
    confirmedId = '';
    update(frame);
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    shutdown();
  }

  return { configure, setLock, getLockSuffix, getSessionCost, dispose };
}

module.exports = { createContextBarController };
