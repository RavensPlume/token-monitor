// @ts-check
'use strict';

/** @typedef {{enabled?:boolean, manual?:boolean, followWindow?:boolean, offsetX?:number, offsetY?:number, showSpeed?:boolean, showCache?:boolean, showUsage?:boolean, showUsageWarning?:boolean, usageThreshold?:number, showCompactionWarning?:boolean, compactionThreshold?:number}} Preferences */
/** @typedef {{codexContextBar?:Preferences, clients:string, deviceId:string, hubMode:string, sessionTitlesEnabled:boolean, hubSyncSessionTitles:boolean, customScanPaths?:{codex?:string[]}}} Settings */
/** @typedef {{client:string, sessionId:string, snapshotSource?:number}} Request */
/** @typedef {{found?:boolean, client?:string, sessionId?:string, canonicalSessionId?:string, usageSource?:string, contextBarVerified?:boolean, contextBarProof?:string, error?:unknown}} Detail */
/** @typedef {Electron.IpcMainInvokeEvent | Electron.IpcMainEvent} Sender */
/** @typedef {{webContents:Electron.WebContents, isDestroyed:()=>boolean}} Surface */
/** @typedef {{sessions?:Record<string,unknown>}} Period */
/** @typedef {{deviceId:string, today?:Period, month?:Period, allTime?:Period, periods?:Record<string,Period>}} Device */

/** @param {number|undefined} n */
function dip(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(-32768, Math.min(32768, Math.round(n))) : 0;
}

/** @param {Preferences|null} [value] */
function normalizeContextBar(value) {
  const threshold = value?.usageThreshold;
  const count = value?.compactionThreshold;
  return {
    enabled: value?.enabled === true, manual: value?.manual === true, followWindow: value?.followWindow === true,
    offsetX: dip(value?.offsetX), offsetY: dip(value?.offsetY),
    showSpeed: value?.showSpeed !== false,
    showCache: value?.showCache !== false,
    showUsage: value?.showUsage !== false,
    showUsageWarning: value?.showUsageWarning !== false,
    usageThreshold: threshold != null && Number.isInteger(threshold) && threshold >= 1 && threshold <= 100 ? threshold : 85,
    showCompactionWarning: value?.showCompactionWarning !== false,
    compactionThreshold: count != null && Number.isInteger(count) && count >= 1 && count <= 999 ? count : 3
  };
}

/** @param {Sender} event @param {Surface|null} win */
function fromWindow(event, win) {
  return Boolean(win && !win.isDestroyed() && event.sender === win.webContents
    && event.senderFrame && event.senderFrame === event.sender.mainFrame);
}

/**
 * A synced list can contain the same session key on several devices. Never
 * treat a renderer-supplied device ID or a Hub row alone as proof of origin.
 * @param {Request} request
 * @param {{generation:number,deviceId:string,mode:string,hubMode:string,localDevice?:Device|null,stats?:{devices?:Device[],sessionDetailsOmitted?:Record<string,number>}|null}} source
 */
function canLockLocalSession({ client, sessionId, snapshotSource }, source) {
  if (client !== 'codex' || !sessionId || !source.deviceId) return false;
  if (snapshotSource != null && snapshotSource !== source.generation) return false;
  if (source.mode === 'local' && source.hubMode === 'local') return true;
  if (source.mode !== 'sync' || snapshotSource !== source.generation
    || source.localDevice?.deviceId !== source.deviceId || !source.stats?.devices) return false;
  const key = 'codex:' + sessionId;
  /** @param {Device} device */
  const owns = device => [device.today, device.month, device.allTime, ...Object.values(device.periods || {})]
    .some(period => period?.sessions && Object.hasOwn(period.sessions, key));
  if (!owns(source.localDevice)) return false;
  const owners = source.stats.devices.filter(owns);
  return owners.length === 1 && owners[0].deviceId === source.deviceId
    && !Object.values(source.stats.sessionDetailsOmitted || {}).some(count => count > 0);
}

/**
 * The dashboard gets a handle to its last confirmed detail, never a way to
 * choose a path or submit an identity. Closing it drops the handle, not a lock.
 * @param {{
 *  controller:ReturnType<typeof import('./controller').createContextBarController>,
 *  overlay:ReturnType<typeof import('./overlay').createContextBarOverlay>,
 *  main:()=>Surface|null, dashboard:()=>Surface|null, isLocal:(request:Request)=>boolean
 * }} deps
 */
function createContextBarHost({ controller, overlay, main, dashboard, isLocal }) {
  let enabled = false;
  let disposed = false;
  let source = '';
  let revision = 0;
  /** @type {{ticket:number, request:Request, nativeSessionId:string, proof:string, frame:Electron.WebFrameMain|null}|null} */
  let candidate = null;
  /** @type {{sessionId:string, nativeSessionId:string,proof:string}|null} */
  let lock = null;

  function invalidate() {
    revision++;
    candidate = null;
  }

  function dashboardStatus() {
    const locked = !!candidate && candidate.nativeSessionId === lock?.nativeSessionId && candidate.proof === lock.proof;
    return { enabled, ticket: candidate?.ticket ?? null, locked, suffix: locked ? controller.getLockSuffix() : null };
  }

  function mainStatus() {
    return { enabled, suffix: controller.getLockSuffix() };
  }

  /** @param {Sender} event */
  function status(event) {
    if (disposed) return null;
    if (fromWindow(event, main())) return mainStatus();
    return fromWindow(event, dashboard()) ? dashboardStatus() : null;
  }

  function publish() {
    /** @param {Surface|null} win @param {ReturnType<typeof mainStatus>} data */
    function send(win, data) {
      if (!win || win.isDestroyed()) return;
      try { win.webContents.send('context-bar:changed', data); } catch (_) {}
    }
    send(main(), mainStatus());
    send(dashboard(), dashboardStatus());
  }

  /** @param {{settings:Settings,generation:number,accountGeneration?:number,language:string,theme:'light'|'dark'|'system',suspended?:boolean}} options */
  function configure({ settings, generation, accountGeneration, language, theme, suspended }) {
    if (disposed) return;
    const prefs = normalizeContextBar(settings.codexContextBar);
    const active = !suspended && prefs.enabled && settings.clients.split(',').includes('codex');
    if (!active && !enabled) return;
    const codex = settings.customScanPaths?.codex || [];
    const key = JSON.stringify([generation, settings.hubMode, settings.deviceId, accountGeneration, settings.sessionTitlesEnabled,
      settings.hubSyncSessionTitles, codex]);
    const changed = enabled !== active || source !== key;
    if (changed) {
      enabled = active;
      source = key;
      invalidate();
      lock = null;
    }
    controller.configure({ enabled, sourceKey: key, customScanPaths: { codex }, manual: prefs.manual, followWindow: prefs.followWindow });
    if (enabled) overlay.configure({ ...prefs, language, theme });
    else overlay.close();
    if (changed) publish();
  }

  /** @param {Sender} event @param {Request} request @param {(verify:boolean)=>Promise<Detail>} read */
  async function readDetail(event, request, read) {
    if (!enabled || !fromWindow(event, dashboard())) return read(false);
    invalidate();
    if (request.client !== 'codex' || !isLocal(request)) return read(false);
    const ticket = revision;
    const frame = event.senderFrame;
    const { contextBarVerified, contextBarProof, ...detail } = await read(true);
    if (ticket !== revision || !fromWindow(event, dashboard()) || frame !== event.senderFrame || !isLocal(request)
      || !contextBarVerified || !contextBarProof || !/^[a-f0-9]{64}$/.test(contextBarProof)
      || detail.found !== true || detail.error || detail.usageSource === 'codex-dots-local'
      || detail.client !== 'codex' || detail.sessionId !== request.sessionId || !detail.canonicalSessionId) return detail;
    candidate = { ticket, request, nativeSessionId: detail.canonicalSessionId, proof: contextBarProof, frame };
    return { ...detail, contextBarTicket: ticket };
  }

  /** @param {Sender} event @param {unknown} ticket @param {unknown} pin */
  function set(event, ticket, pin) {
    if (!enabled || typeof pin !== 'boolean') return false;
    const current = candidate;
    const unlockMain = !pin && ticket === null && fromWindow(event, main());
    if (!unlockMain && (!current || current.ticket !== ticket || current.frame !== event.senderFrame
      || !fromWindow(event, dashboard()) || !isLocal(current.request))) return false;
    const next = pin && current ? { sessionId: current.request.sessionId, nativeSessionId: current.nativeSessionId,
      scope: /** @type {const} */ ('session'), proof: current.proof } : null;
    if (!controller.setLock(next)) return false;
    lock = next;
    publish();
    return true;
  }

  /** @param {Sender} event */
  function forget(event) {
    if (fromWindow(event, dashboard())) invalidate();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    enabled = false;
    invalidate();
    lock = null;
    controller.dispose();
    overlay.dispose();
  }

  return { configure, readDetail, set, status, forget, invalidate, owns: overlay.owns, dispose };
}

module.exports = { normalizeContextBar, fromWindow, canLockLocalSession, createContextBarHost };
