// @ts-check
'use strict';

const path = require('node:path');
const { placeBar, placeCard } = require('./placement');
const { createWindowLayer } = require('./windowLayer');

/** @typedef {Parameters<Parameters<typeof import('./controller').createContextBarController>[0]['onState']>[0]} State */
/** @typedef {Extract<State,{visible:true}>} Visible */
/** @typedef {{showSpeed?:boolean,showCache?:boolean,showUsage?:boolean,showUsageWarning?:boolean,usageThreshold?:number,showCompactionWarning?:boolean,compactionThreshold?:number}} Metrics */
/** @typedef {Parameters<typeof placeBar>[2] & Metrics & {theme?:string,language?:string}} Options */
/** @typedef {{electron:Pick<typeof import('electron'),'BrowserWindow'|'screen'|'nativeTheme'|'powerMonitor'>,logger?:(message:string)=>void,layerFactory?:typeof createWindowLayer,readCost?:()=>string|null}} Host */
/** @typedef {(window:Electron.BrowserWindow)=>boolean} Guard */

const categories = /** @type {const} */ (['toolOutput', 'user', 'assistant', 'toolCall', 'instructions']);
const locales = /** @type {const} */ (['en', 'zh-CN', 'zh-TW', 'ko', 'ja', 'es', 'pt-BR']);
const reasons = ['empty', 'image', 'reasoning', 'metadata', 'unknown', 'compaction', 'rollback', 'invalid', 'limit'];
// Match the host's 30-minute recent-context horizon. A quiet log can still
// have a valid estimate, so label the age rather than inventing a reset.
const OLD_LOG = 30 * 60 * 1000;
const RATE_TTL = 60000;
const TOP_CHECK_MS = 500;

/** @param {Visible} state */
function recentRate({ analysis }) {
  const { sampledAt, tokPerSec } = analysis?.metrics ?? {};
  if (sampledAt == null || tokPerSec == null || !(tokPerSec > 0) || !Number.isFinite(tokPerSec)) return null;
  const age = Date.now() - sampledAt;
  return age >= 0 && age < RATE_TTL ? tokPerSec : null;
}

/** @param {Visible} state @param {boolean} old @param {boolean} dark @param {string} language @param {Metrics} prefs */
function displayData(state, old, dark, language, prefs) {
  const { status, lockSuffix, mode, analysis } = state;
  const raw = analysis?.counts;
  const counts = raw ? categories.map(key => raw[key]) : null;
  const used = analysis?.context?.contextTokens ?? null;
  const capacity = analysis?.context?.contextWindow ?? null;
  const total = analysis?.total ?? null;
  const hit = analysis?.metrics?.cacheHitRate;
  const meterStatus = analysis?.meterStatus ?? 'current';
  const historical = meterStatus === 'previous' || meterStatus === 'inherited';
  const usageThreshold = prefs.showUsageWarning === true ? prefs.usageThreshold ?? null : null;
  // The reported occupancy and local estimates are independent clocks. Never
  // borrow from free space or alter the original estimates to force a match.
  let segments = null;
  let adjusted = false;
  const intact = analysis && analysis.scope !== 'unknown' &&
    (counts || analysis.reasons.some(key => ['image', 'reasoning', 'metadata', 'unknown'].includes(key)));
  const meterOnly = !intact && analysis?.meterStatus != null && meterStatus !== 'waiting' &&
    used != null && used >= 0 && capacity != null && capacity > 0;
  if (meterOnly) {
    segments = [Math.min(used,capacity),Math.max(0,capacity-used)];
  } else if (intact && used != null && used >= 0 && capacity && capacity > 0) {
    // Preserve the real residual even when the log reports over-capacity.
    // With zero free space the flex track automatically fits the used parts.
    const factor = total && total > used ? used / total : 1;
    adjusted = factor < 1;
    segments = (counts ?? [0, 0, 0, 0, 0]).map(n => n * factor);
    segments.push(Math.max(0, used - (total ?? 0)), Math.max(0, capacity - used));
  }
  return {
    locale: locales.find(code => code === language) ?? 'en',
    showSpeed: prefs.showSpeed !== false,
    showCache: prefs.showCache !== false,
    showUsage: prefs.showUsage !== false,
    // Compare the reported tokens before rounding the displayed percentage.
    usageThreshold,
    usageWarning: !historical && usageThreshold != null &&
      used != null && capacity != null && capacity > 0 && used * 100 >= capacity * usageThreshold,
    dark, old, status, bindingReason: state.bindingReason, locked: mode === 'locked' ? lockSuffix : null,
    counts, total, used, capacity, segments, adjusted, meterOnly, meterStatus,
    tokPerSec: historical ? null : recentRate(state),
    cacheHitRate: !historical && hit != null && hit >= 0 && hit <= 1 ? hit : null,
    reasons: reasons.filter(reason => analysis?.reasons.includes(reason)),
    updatedAt: analysis?.context ? analysis.measuredAt ?? null : analysis?.updatedAt ?? null
  };
}

/** @param {Visible} current @param {Metrics} prefs */
function activityData(current, prefs) {
  const activity = current.analysis?.activity;
  if (!activity) return undefined;
  const { workMs, partialTime, compactions, partialCount } = activity;
  return { workMs, partialTime, compactions, partialCount,
    warning: prefs.showCompactionWarning !== false && compactions >= (prefs.compactionThreshold ?? 3) };
}

/** @typedef {ReturnType<typeof displayData> & {sessionCost?:string|null,activity?:ReturnType<typeof activityData>}} SurfaceData */
/** @typedef {SurfaceData & {card:boolean,width:number}} Payload */

/**
 * A window belongs to one visible selection only. A late load can never
 * show a destroyed surface. Only the strip's isolated preload reports
 * its measured width. Hover and placement stay in main.
 * @param {Host} host @param {boolean} card @param {()=>void} [onFailure] @param {()=>void} [onResize]
 */
function surface({ electron, logger }, card, onFailure, onResize) {
  /** @type {Electron.BrowserWindow|null} */
  let win = null;
  /** @type {Payload|null} */
  let data = null;
  let ready = false;
  let paintedWidth = 0;
  /** @type {Guard|null} */
  let guard = null;
  let retryAt = 0;

  function close() {
    const previous = win;
    win = null;
    ready = false;
    guard = null;
    retryAt = 0;
    paintedWidth = 0;
    data = null;
    if (previous && !previous.isDestroyed()) previous.destroy();
  }

  function check() {
    if (!win || !ready || !data || Date.now() < retryAt) return false;
    if (!guard) return win.isVisible();
    const hidden = !win.isVisible();
    if (hidden) {
      win.setOpacity(0);
      win.showInactive();
    }
    if (!guard(win)) {
      win.hide();
      retryAt = Date.now() + 500;
      return false;
    }
    if (hidden) win.setOpacity(1);
    return true;
  }

  function paint() {
    if (!win || !ready || !data) return;
    win.webContents.send('context-bar:display', data);
    if (guard) check();
    else if (!win.isVisible()) win.showInactive();
  }

  /** @param {Electron.Rectangle} bounds @param {SurfaceData} next @param {Guard|null} verify */
  function show(bounds, next, verify) {
    if (win && Boolean(verify) !== Boolean(guard)) close();
    guard = verify;
    data = { ...next, card, width: bounds.width };
    if (win) {
      win.setBounds(bounds);
      paint();
      return;
    }
    const current = new electron.BrowserWindow({
      ...bounds, show: false, frame: false, type: 'toolbar', focusable: false,
      transparent: true, backgroundColor: '#00000000', thickFrame: false, hasShadow: false,
      alwaysOnTop: !guard, skipTaskbar: true, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false,
      webPreferences: {
        preload: path.join(__dirname, 'overlayPreload.js'), zoomMode: 'isolated',
        sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false
      }
    });
    win = current;
    if (!card) current.webContents.ipc.on('context-bar:width', (event, value) => {
      if (win !== current || event.senderFrame !== current.webContents.mainFrame || !data ||
        !Number.isInteger(value) || value < 1 || value > data.width || value === paintedWidth) return;
      paintedWidth = value;
      onResize?.();
    });
    current.setIgnoreMouseEvents(true);
    // Windows may inflate even a frameless constructor's initial bounds.
    current.setBounds(bounds);
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('will-navigate', event => event.preventDefault());
    function failed() {
      if (win !== current) return;
      close();
      onFailure?.();
      logger?.('[context-bar] display unavailable');
    }
    current.once('closed', failed);
    current.webContents.once('render-process-gone', failed);
    current.webContents.once('preload-error', failed);
    current.loadFile(path.join(__dirname, '../renderer/contextBar/overlay.html')).then(() => {
      if (win !== current) return;
      ready = true;
      paint();
    }).catch(failed);
  }

  return {
    show, close, check, window: () => win, width: () => paintedWidth,
    /** @param {string|null} cost */
    refreshCost(cost) {
      if (!data?.card || data.sessionCost === cost) return;
      data = { ...data, sessionCost: cost };
      paint();
    },
    owns: (/** @type {Electron.BaseWindow} */ candidate) => win !== null && candidate === win
  };
}

/** @param {Host} host */
function createContextBarOverlay(host) {
  const { screen, nativeTheme, powerMonitor } = host.electron;
  /** @type {ReturnType<typeof createWindowLayer>|null|undefined} */
  let layer;
  function getLayer() {
    if (layer === undefined) {
      try { layer = (host.layerFactory ?? createWindowLayer)(); }
      catch { layer = null; }
    }
    return layer;
  }
  const strip = surface(host, false, close, () => {
    if (hoverTicks) refresh();
  });
  const card = surface(host, true);
  /** @type {Options} */
  let options = {};
  /** @type {Visible|null} */
  let state = null;
  /** @type {ReturnType<typeof placeBar>} */
  let layout = null;
  /** @type {NodeJS.Timeout|undefined} */
  let timer;
  let disposed = false;
  let old = false;
  let rateVisible = false;
  let hoverTicks = 0;
  let costTicks = 0;
  let lastWidth = 0;
  let lastGeometry = '';
  let lastTopCheck = 0;

  function leave() {
    hoverTicks = 0;
    costTicks = 0;
    card.close();
  }

  // A shell restore can finish after the wake event. Retry on the existing
  // heartbeat, including after a clock adjustment. A following window must
  // never be raised here, even when native ordering is unavailable.
  function checkTopmost() {
    if (!state || state.layer) return;
    lastTopCheck = Date.now();
    for (const win of [strip.window(), card.window()]) {
      if (!win || win.isDestroyed() || !win.isVisible()) continue;
      try {
        if (!win.isAlwaysOnTop()) win.setAlwaysOnTop(true, 'pop-up-menu');
      } catch { /* The shell may still be restoring one of the windows. */ }
    }
  }

  function hide() {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
      nativeTheme.removeListener('updated', refresh);
      powerMonitor?.removeListener('resume', checkTopmost);
      powerMonitor?.removeListener('unlock-screen', checkTopmost);
    }
    lastTopCheck = 0;
    layout = null;
    leave();
    strip.close();
  }

  function oldLog() {
    const a = state?.analysis;
    return !!a && Date.now() - (a.measuredAt ?? a.updatedAt) >= OLD_LOG;
  }

  /** @param {Electron.Rectangle} bar */
  function paintedBar(bar) {
    const width = Math.min(strip.width() || bar.width, bar.width);
    return { ...bar, x: bar.x + bar.width - width, width };
  }

  /** @param {import('./windowLayer').Target} target @param {Electron.Rectangle} area @param {boolean} partial */
  function clear(target, area, partial) {
    const api = getLayer();
    if (!api) return false;
    try {
      const ignore = [strip.window(), card.window()].flatMap(w => w && !w.isDestroyed() ? [api.local(w)] : []);
      return api.clear(target, screen.dipToScreenRect(null, area), ignore, partial);
    } catch { return false; }
  }

  /** @param {import('./foreground').Frame} frame */
  function backgroundVisible(frame) {
    const next = placeBar(screen, { ...frame, mode: 'auto' }, options);
    if (!next) return false;
    const key = JSON.stringify([frame.windowId, frame.dpi, next.bar.width, options]);
    if (key !== lastGeometry) lastWidth = 0;
    lastGeometry = key;
    // A covered strip is destroyed. Its container can be much wider than
    // its painted content, so keep the last measurement across heartbeats.
    if (strip.width()) lastWidth = strip.width();
    const width = Math.min(lastWidth || next.bar.width, next.bar.width);
    return clear(frame, { ...next.bar, width, x: next.bar.x + next.bar.width - width }, false);
  }

  /** @param {Electron.BrowserWindow} win */
  function alignStrip(win) {
    return !!state?.layer && !!layer?.place(win, { ...state.layer, rect: state.rect });
  }

  /** @param {Electron.BrowserWindow} win */
  function alignCard(win) {
    if (!state?.layer || !layer || !strip.window()) return false;
    const target = { ...state.layer, rect: state.rect };
    return clear(target, win.getBounds(), true) && layer.place(win, target, strip.window());
  }

  function readCost() {
    if (!state?.analysis || !host.readCost) return null;
    try { return host.readCost(); } catch { return null; }
  }

  function draw() {
    if (!state || !layout) return;
    const { bar, visible } = layout;
    const { theme, language = 'zh-CN' } = options;
    const dark = theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors);
    const data = displayData(state, old, dark, language, options);
    rateVisible = data.tokPerSec != null;
    const follow = state.layer && getLayer();
    if (!follow && state.layer?.background) return hide();
    strip.show(bar, data, follow ? alignStrip : null);
    if (hoverTicks === 3) {
      const bounds = placeCard(paintedBar(bar), visible, data.meterOnly ? 200 : data.counts || data.segments ? 376 : 154);
      if (bounds) {
        costTicks = 0;
        card.show(bounds, { ...data, sessionCost: readCost(), activity: activityData(state, options) }, follow ? alignCard : null);
      } else card.close();
    }
  }

  /** @param {Electron.Rectangle} bar */
  function overStrip(bar) {
    const { x, y } = screen.getCursorScreenPoint();
    bar = paintedBar(bar);
    if (x < bar.x || x >= bar.x + bar.width || y < bar.y || y >= bar.y + bar.height) return false;
    const radius = bar.height / 2;
    const half = bar.width / 2;
    const dx = Math.abs(x + 0.5 - (bar.x + bar.width / 2));
    const dy = y + 0.5 - (bar.y + radius);
    return Math.hypot(Math.max(0, dx - (half - radius)), dy) <= radius;
  }

  function tick() {
    if (!layout) return;
    if (!strip.check()) { if (hoverTicks) leave(); return; }
    if (!overStrip(layout.bar) || (state?.layer && layer &&
      !clear({ ...state.layer, rect: state.rect }, paintedBar(layout.bar), true))) {
      if (hoverTicks) leave();
    } else if (hoverTicks < 3 && ++hoverTicks === 3) draw();
    else if (hoverTicks === 3 && card.check() && ++costTicks >= 10) {
      costTicks = 0;
      card.refreshCost(readCost());
    }
    const elapsed = Date.now() - lastTopCheck;
    if (!state?.layer && (elapsed < 0 || elapsed >= TOP_CHECK_MS)) checkTopmost();
    if (old !== oldLog() || (rateVisible && state && recentRate(state) == null)) refresh();
  }

  function refresh() {
    if (!state) return;
    const next = placeBar(screen, state, options);
    if (!next) return hide();
    if (hoverTicks && !overStrip(next.bar)) leave();
    layout = next;
    old = oldLog();
    draw();
    if (!timer) {
      timer = setInterval(tick, 100);
      nativeTheme.on('updated', refresh);
      powerMonitor?.on('resume', checkTopmost);
      powerMonitor?.on('unlock-screen', checkTopmost);
    }
  }

  function close() {
    screen.removeListener('display-metrics-changed', refresh);
    screen.removeListener('display-added', refresh);
    screen.removeListener('display-removed', refresh);
    state = null;
    hide();
  }

  /** @param {State} next */
  function show(next) {
    if (disposed) return;
    if (!next.visible) return close();
    // A DPI change can temporarily leave no usable space. Keep observing the
    // foreground target even when its windows and hover timer are suspended.
    if (!state) {
      screen.on('display-metrics-changed', refresh);
      screen.on('display-added', refresh);
      screen.on('display-removed', refresh);
    }
    // The controller publishes a hidden state before a change of selection.
    // Also retract old numbers immediately on invalidation within a selection.
    if (state?.layer?.windowId !== next.layer?.windowId ||
      (state?.analysis && !next.analysis) || (state?.analysis?.counts && !next.analysis?.counts)) hide();
    state = next;
    refresh();
  }

  /** @param {Options} next */
  function configure(next) {
    if (disposed) return;
    options = { ...next };
    refresh();
  }

  function dispose() {
    disposed = true;
    close();
  }

  /** @param {Electron.BaseWindow} win */
  function owns(win) {
    return strip.owns(win) || card.owns(win);
  }

  return { show, configure, close, owns, dispose, backgroundVisible };
}

module.exports = { createContextBarOverlay };
