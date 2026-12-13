'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createContextBarOverlay } = require('../../src/electron/contextBar/overlay');
const { placeBar, placeCard } = require('../../src/electron/contextBar/placement');

function display(workArea, scale = 1) {
  function convert(rect, ratio) {
    return Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * ratio)]));
  }
  return {
    screenToDipRect: (_, rect) => convert(rect, 1 / scale),
    dipToScreenRect: (_, rect) => convert(rect, scale),
    getDisplayMatching: () => ({ workArea })
  };
}
const rect = { x: 0, y: 0, width: 1000, height: 800 };
const screen = display(rect);
const anchor = { x: 250, y: 710, width: 340, height: 28 };
const target = { rect, anchor, mode: 'auto' };

test('both automatic and locked strips fit the same compact safe rectangle', () => {
  const place = (patch, mode = 'auto') => placeBar(screen, { ...target, mode, anchor: { ...anchor, ...patch } }, {});
  assert.deepEqual(place({}).bar, { x: 250, y: 712, width: 340, height: 24 });
  assert.equal(place({ width: 80 }).bar.width, 80);
  assert.equal(place({ width: 79 }), null);
  assert.equal(place({ width: 79 }, 'locked'), null);
  assert.equal(place({ width: 80 }, 'locked').bar.width, 80);
  assert.equal(place({ width: 156 }, 'locked').bar.width, 156);
  assert.equal(place({ height: 23 }), null);
  assert.equal(placeBar(screen, { ...target, anchor: null }, {}), null);
  assert.equal(place({ x: 970 }), null);
});

test('negative secondary desktop coordinates, physical scaling and taskbar clipping', () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3]) {
    const work = { x: -1280, y: -200, width: 1280, height: 1000 };
    const secondary = display(work, scale);
    const scaled = {
      rect: secondary.dipToScreenRect(null, { ...work, width: 1800, height: 1100 }),
      anchor: secondary.dipToScreenRect(null, { x: -200, y: 776, width: 264, height: 28 })
    };
    assert.deepEqual(placeBar(secondary, scaled, {}), {
      bar: { x: -200, y: 776, width: 200, height: 24 }, visible: work
    });
  }
});

test('a temporarily undersized anchor recovers on DPI change without a new session update', async t => {
  const { overlay, windows, desktop } = fixture(t);
  overlay.show(state);
  await windows[0].loaded();
  t.mock.timers.tick(300);
  await windows[1].loaded();
  Object.assign(desktop, display(rect, 1.75));
  desktop.emit('display-metrics-changed');
  assert.ok(windows.every(w => w.isDestroyed()));
  const queries = desktop.getCursorScreenPoint.mock.callCount();
  t.mock.timers.tick(500);
  assert.equal(desktop.getCursorScreenPoint.mock.callCount(), queries);
  Object.assign(desktop, display(rect, 1));
  desktop.emit('display-metrics-changed');
  assert.equal(windows.length, 3);
  await windows[2].loaded();
  assert.deepEqual(windows[2].bounds, { x: 250, y: 712, width: 340, height: 24 });
  t.mock.timers.tick(300);
  assert.deepEqual(windows[3].bounds, { x: 248, y: 326, width: 344, height: 376 });
  overlay.show({ visible: false });
  for (const event of ['display-metrics-changed', 'display-added', 'display-removed']) {
    assert.equal(desktop.listenerCount(event), 0);
    desktop.emit(event);
  }
  assert.equal(windows.length, 4);
});

test('manual offsets stay in logical units across live scaling changes', async t => {
  const { overlay, windows, desktop } = fixture(t);
  const frame = { ...state, rect: { ...rect, width: 1600, height: 1200 }, anchor: null };
  overlay.configure({ manual: true, offsetX: -20, offsetY: -10 });
  Object.assign(desktop, display(frame.rect, 1));
  overlay.show(frame);
  await windows[0].loaded();
  assert.deepEqual(windows[0].bounds, { x: 1204, y: 1094, width: 360, height: 24 });
  Object.assign(desktop, display({ ...rect, width: 800, height: 600 }, 2));
  desktop.emit('display-metrics-changed');
  assert.equal(windows.length, 1);
  assert.deepEqual(windows[0].bounds, { x: 404, y: 494, width: 360, height: 24 });
});

test('reconnecting a second monitor restores a negative-origin target at its own scale', async t => {
  const { overlay, windows, desktop } = fixture(t);
  const secondary = display({ ...rect, x: -1000 }, 1.5);
  const next = { ...state, dpi: 144,
    rect: secondary.dipToScreenRect(null, { ...rect, x: -1000 }),
    anchor: secondary.dipToScreenRect(null, { ...anchor, x: -750 }) };
  overlay.show(next);
  overlay.show(next);
  assert.equal(windows.length, 0);
  Object.assign(desktop, secondary);
  desktop.emit('display-added');
  assert.equal(windows.length, 1);
  await windows[0].loaded();
  assert.deepEqual(windows[0].bounds, { x: -750, y: 712, width: 340, height: 24 });
  assert.equal(desktop.listenerCount('display-added'), 1);
  Object.assign(desktop, screen);
  desktop.emit('display-removed');
  assert.ok(windows[0].isDestroyed());
  overlay.dispose();
  assert.equal(desktop.listenerCount('display-added'), 0);
});

test('manual offsets are in DIP relative to the visible window and cannot leave it', () => {
  const manual = { ...target, anchor: null, rect: { x: 125, y: 60, width: 600, height: 1000 } };
  const position = (offsetX, offsetY) => placeBar(screen, manual, { manual: true, offsetX, offsetY }).bar;
  assert.deepEqual(position(-50, 12), { x: 299, y: 716, width: 360, height: 24 });
  assert.deepEqual(position(999, -999), { x: 365, y: 60, width: 360, height: 24 });
  assert.deepEqual(position(-999, 999), { x: 125, y: 776, width: 360, height: 24 });
});

test('hover centers just above the strip, flips only when necessary, and stays in Codex', () => {
  const { bar, visible } = placeBar(screen, target, {});
  assert.deepEqual(placeCard(bar, visible, 376), { x: 248, y: 326, width: 344, height: 376 });
  assert.deepEqual(placeCard({ ...bar, width: 116, y: 164 }, visible, 154),
    { x: 136, y: 0, width: 344, height: 154 });
  assert.deepEqual(placeCard({ ...bar, width: 116, y: 163 }, visible, 154),
    { x: 136, y: 197, width: 344, height: 154 });
  assert.deepEqual(placeCard({ ...bar, x: 0, width: 100, y: 10 }, visible, 320),
    { x: 0, y: 44, width: 344, height: 320 });
  assert.deepEqual(placeCard({ ...bar, x: 900, width: 100 }, visible, 154),
    { x: 656, y: 548, width: 344, height: 154 });
  assert.equal(placeCard(bar, visible, 720), null);
  assert.equal(placeCard(bar, { ...visible, width: 300 }, 320), null);
});

const time = Date.UTC(2026, 11, 12, 1, 30);
const analysis = {
  updatedAt: time, counts: { toolOutput: 4, user: 2, assistant: 2, toolCall: 1, instructions: 1, secret: 'private' },
  total: 10, context: { contextTokens: 35, contextWindow: 100, file: 'private' },
  reasons: ['image', 'reasoning', 'private'], secret: 'private'
};
const state = { ...target, visible: true, status: 'partial', analysis, title: 'private' };

function fixture(t, layerFactory, readCost) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: time });
  const windows = [];
  const cursor = { x: 440, y: 720 };
  const desktop = Object.assign(new EventEmitter(), screen, {
    getCursorScreenPoint: t.mock.fn(() => cursor)
  });
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
  const powerMonitor = new EventEmitter();
  class Window extends EventEmitter {
    constructor(options) {
      super();
      windows.push(this);
      this.options = options;
      this.topmost = options.alwaysOnTop;
      this.restoreAttempts = 0;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, ipc: new EventEmitter(),
        send: (channel, data) => {
          assert.equal(channel, 'context-bar:display');
          this.data = data;
        },
        setWindowOpenHandler: fn => { this.open = fn; }
      });
    }
    setBounds(bounds) { this.bounds = bounds; }
    getBounds() { return this.bounds; }
    setIgnoreMouseEvents(ignore) { this.ignoresMouse = ignore; }
    setOpacity(value) { this.opacity = value; }
    hide() { this.visible = false; }
    loadFile() { return new Promise(resolve => { this.loaded = resolve; }); }
    showInactive() { this.visible = true; }
    isVisible() { return !!this.visible; }
    isAlwaysOnTop() { return this.topmost; }
    setAlwaysOnTop(value) {
      this.restoreAttempts++;
      if (this.shellBusy) throw new Error('shell is restoring');
      this.topmost = value;
    }
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
  }
  const overlay = createContextBarOverlay({ electron: { BrowserWindow: Window, nativeTheme, screen: desktop, powerMonitor }, layerFactory, readCost });
  t.after(() => overlay.dispose());
  return { overlay, windows, cursor, desktop, nativeTheme, powerMonitor };
}

test('only the hovered detail receives the formatted cost and refreshes when collection catches up', async t => {
  let cost = '$18.11', reads = 0;
  const { overlay, windows, cursor } = fixture(t, undefined, () => { reads++; return cost; });
  cursor.x = 0;
  overlay.show(state);
  const [strip] = windows;
  await strip.loaded();
  t.mock.timers.tick(1100);
  assert.equal(reads, 0);
  Object.assign(cursor, { x:strip.bounds.x + 10, y:strip.bounds.y + 10 });
  t.mock.timers.tick(400);
  const card = windows[1];
  await card.loaded();
  assert.equal(card.data.sessionCost, '$18.11');
  assert.ok(!strip.data.sessionCost);
  cost = '$20.22';
  t.mock.timers.tick(1100);
  assert.equal(card.data.sessionCost, '$20.22');
  cost = null;
  t.mock.timers.tick(1100);
  assert.equal(card.data.sessionCost, null);
  cursor.x = 30;
  t.mock.timers.tick(200);
  const left = reads;
  t.mock.timers.tick(1500);
  assert.equal(reads, left);
});

test('activity belongs only to the hover and its warning never controls the strip', async t => {
  const { overlay, windows, cursor } = fixture(t);
  const update = compactions => overlay.show({ ...state,analysis: { ...state.analysis,
    activity: { workMs: 187000,compactions,partialTime:false,partialCount:false,secret:'not-for-display' } } });
  const prefs = { showUsage:false,showUsageWarning:false,showCompactionWarning:true,compactionThreshold:3 };
  overlay.configure(prefs);
  update(2);
  const [strip] = windows;
  await strip.loaded();
  Object.assign(cursor,{x:strip.bounds.x+10,y:strip.bounds.y+10});
  t.mock.timers.tick(400);
  const detail = windows[1];
  await detail.loaded();
  assert.equal(detail.data.activity.workMs,187000);
  assert.equal(detail.data.activity.warning,false);
  update(3);
  assert.equal(detail.data.activity.warning,true);
  assert.equal(strip.data.activity,undefined);
  assert.equal(strip.data.usageWarning,false);
  assert.ok(!JSON.stringify(detail.data).includes('not-for-display'));
  overlay.configure({...prefs,compactionThreshold:4});
  assert.equal(detail.data.activity.warning,false);
  update(5);
  assert.equal(detail.data.activity.warning,true);
  overlay.configure({...prefs,showCompactionWarning:false});
  assert.equal(detail.data.activity.warning,false);
  assert.equal(detail.data.activity.compactions,5);
});

test('isolated passive window receives only allowlisted display data and follows theme', async t => {
  const { overlay, windows, nativeTheme, desktop } = fixture(t);
  overlay.show(state);
  const [strip] = windows;
  assert.ok(overlay.owns(strip));
  assert.ok(!overlay.owns(null));
  assert.ok(!strip.isVisible());
  assert.equal(strip.options.focusable, false);
  assert.equal(strip.options.skipTaskbar, true);
  assert.equal(strip.options.transparent, true);
  assert.ok(strip.ignoresMouse);
  const { sandbox, contextIsolation, nodeIntegration } = strip.options.webPreferences;
  assert.ok(sandbox && contextIsolation && !nodeIntegration);
  assert.equal(strip.open().action, 'deny');
  await strip.loaded();
  assert.ok(strip.isVisible());
  assert.doesNotMatch(JSON.stringify(strip.data), /private|rect|anchor|windowId/);
  assert.deepEqual(strip.data.counts, [4, 2, 2, 1, 1]);
  assert.deepEqual(strip.data.segments, [4, 2, 2, 1, 1, 25, 65]);
  assert.deepEqual(strip.data.reasons, ['image', 'reasoning']);
  assert.equal(strip.data.dark, false);
  nativeTheme.shouldUseDarkColors = true;
  nativeTheme.emit('updated');
  assert.equal(strip.data.dark, true);
  overlay.configure({ theme: 'light', language: 'en' });
  assert.equal(strip.data.dark, false);
  assert.equal(strip.data.locale, 'en');
  overlay.close();
  assert.ok(!overlay.owns(strip));
  assert.ok(strip.isDestroyed());
  assert.equal(nativeTheme.listenerCount('updated'), 0);
  assert.equal(desktop.listenerCount('display-metrics-changed'), 0);
  t.mock.timers.tick(500);
  assert.equal(desktop.getCursorScreenPoint.mock.callCount(), 0);
});

test('usage warning follows unrounded context occupancy and clears on compaction or lost capacity', async t => {
  const { overlay, windows } = fixture(t);
  const update = (contextTokens, contextWindow = 10000) => overlay.show({
    ...state, analysis: { ...analysis, context: { contextTokens, contextWindow } }
  });
  overlay.configure({ usageThreshold: 85, showUsageWarning: true });
  update(8499);
  const [strip] = windows;
  await strip.loaded();
  assert.equal(strip.data.usageThreshold, 85);
  assert.equal(strip.data.usageWarning, false);
  update(8500);
  assert.equal(strip.data.usageWarning, true);
  overlay.configure({ usageThreshold: 86, showUsageWarning: true });
  assert.equal(strip.data.usageThreshold, 86);
  assert.equal(strip.data.usageWarning, false);
  update(10001);
  assert.equal(strip.data.usageWarning, true);
  overlay.configure({ usageThreshold: 86, showUsageWarning: false });
  assert.equal(strip.data.usageThreshold, null);
  assert.equal(strip.data.usageWarning, false);
  overlay.configure({ usageThreshold: 86, showUsageWarning: true });
  assert.equal(strip.data.usageWarning, true);
  update(2200);
  assert.equal(strip.data.usageWarning, false);
  update(9000, null);
  assert.equal(strip.data.usageWarning, false);
  update(null);
  assert.equal(strip.data.usageWarning, false);
  assert.equal(windows.length, 1);
});

test('language changes update the existing strip and hovered detail with the resolved app locale', async t => {
  const { overlay, windows, cursor } = fixture(t);
  overlay.show(state);
  const [strip] = windows;
  await strip.loaded();
  Object.assign(cursor, { x: strip.bounds.x + 5, y: strip.bounds.y + 5 });
  t.mock.timers.tick(300);
  const card = windows[1];
  await card.loaded();
  for (const language of ['zh-TW', 'ko', 'ja', 'es', 'pt-BR', 'en', 'zh-CN', 'unsupported']) {
    overlay.configure({ language });
    const expected = language === 'unsupported' ? 'en' : language;
    assert.equal(strip.data.locale, expected);
    assert.equal(card.data.locale, expected);
    assert.ok(strip.isVisible() && card.isVisible());
    assert.equal(windows.length, 2);
    assert.deepEqual(strip.data.segments, [4, 2, 2, 1, 1, 25, 65]);
  }
});

test('whole-window chart reserves free space and scales excess estimates without negative other', async t => {
  const { windows, overlay } = fixture(t);
  const show = (used, capacity) => overlay.show({ ...state, analysis: { ...analysis,
    context: capacity ? { contextTokens: used, contextWindow: capacity } : null } });
  show(5, 20);
  const [strip] = windows;
  await strip.loaded();
  assert.deepEqual(strip.data.segments, [2, 1, 1, 0.5, 0.5, 0, 15]);
  assert.equal(strip.data.adjusted, true);
  assert.deepEqual(analysis.counts, { toolOutput: 4, user: 2, assistant: 2, toolCall: 1, instructions: 1, secret: 'private' });
  show(10, 10);
  assert.deepEqual(strip.data.segments, [4, 2, 2, 1, 1, 0, 0]);
  show(25, 20);
  assert.deepEqual(strip.data.segments, [4, 2, 2, 1, 1, 15, 0]);
  assert.equal(strip.data.used, 25);
  show(25, 8);
  assert.equal(strip.data.adjusted, false);
  assert.deepEqual(strip.data.segments, [4, 2, 2, 1, 1, 15, 0]);
  show(null, null);
  assert.equal(strip.data.segments, null);
  assert.equal(strip.data.capacity, null);
});

test('image-only usage goes to other but a failed rollback has no recoverable chart', async t => {
  const { windows, overlay } = fixture(t);
  const snapshot = { ...analysis, total: null, counts: null, metrics: null };
  overlay.show({ ...state, status: 'unavailable', analysis: { ...snapshot, reasons: ['image'] } });
  await windows[0].loaded();
  assert.deepEqual(windows[0].data.segments, [0, 0, 0, 0, 0, 35, 65]);
  overlay.show({ ...state, status: 'unavailable', analysis: { ...snapshot, scope: 'unknown', reasons: ['rollback'] } });
  assert.equal(windows[0].data.segments, null);
});

test('a verified meter survives missing breakdown, previous measurements cannot raise a fresh warning', async t => {
  const {windows,overlay}=fixture(t);
  overlay.configure({showUsageWarning:true,usageThreshold:85});
  const snap={...analysis,total:null,counts:null,scope:'unknown',meterStatus:'current',measuredAt:time,
    reasons:['compaction'],context:{contextTokens:93,contextWindow:100}};
  overlay.show({...state,status:'unavailable',analysis:snap});
  await windows[0].loaded();
  const [strip]=windows;
  assert.equal(strip.data.meterOnly,true);
  assert.deepEqual(strip.data.segments,[93,7]);
  assert.equal(strip.data.usageWarning,true);
  for(const meterStatus of ['previous','inherited']){
    overlay.show({...state,status:'unavailable',analysis:{...snap,meterStatus,updatedAt:time,measuredAt:time-6000000}});
    assert.equal(strip.data.usageWarning,false);
    assert.equal(strip.data.old,true);
    assert.deepEqual(strip.data.segments,[93,7]);
    assert.equal(strip.data.meterOnly,true);
  }
  overlay.show({...state,status:'unavailable',analysis:{...snap,context:null,measuredAt:null}});
  assert.equal(strip.data.segments,null);
  assert.equal(strip.data.usageWarning,false);
});

test('a delayed high reading cannot trigger the overlay warning but a newer one can', async t => {
  const { ContextHistory } = require('../../src/electron/contextBar/history');
  const history = new ContextHistory({}, text => text.length);
  const { overlay, windows } = fixture(t);
  overlay.configure({ showUsageWarning: true, usageThreshold: 85 });
  function report(offset, total, cached) {
    history.apply({
      type: 'event_msg', timestamp: new Date(time + offset).toISOString(),
      payload: { type: 'token_count', info: { model_context_window: 200,
        last_token_usage: { total_tokens: total, input_tokens: 100, cached_input_tokens: cached } } }
    });
    overlay.show({ ...state, analysis: history.result(time) });
  }
  report(-1000, 120, 75);
  const [strip] = windows;
  await strip.loaded();
  assert.equal(strip.data.usageWarning, false);
  report(-2000, 180, 25);
  assert.equal(strip.data.usageWarning, false);
  assert.equal(strip.data.used, 120);
  assert.equal(strip.data.cacheHitRate, 0.75);
  report(0, 180, 25);
  assert.equal(strip.data.usageWarning, true);
  assert.equal(strip.data.used, 180);
  assert.equal(strip.data.cacheHitRate, 0.25);
});

test('only current rate is shown, zero cache is measured, no stale metrics after selection change', async t => {
  const { windows, overlay } = fixture(t);
  overlay.show({ ...state, analysis: { ...analysis,
    metrics: { cacheHitRate: 0, tokPerSec: 42, sampledAt: time, secret: 'private' } } });
  const [strip] = windows;
  await strip.loaded();
  assert.equal(strip.data.tokPerSec, 42);
  assert.equal(strip.data.cacheHitRate, 0);
  assert.doesNotMatch(JSON.stringify(strip.data), /secret|private/);
  t.mock.timers.tick(59900);
  assert.equal(strip.data.tokPerSec, 42);
  t.mock.timers.tick(100);
  assert.equal(strip.data.tokPerSec, null);
  assert.equal(strip.data.cacheHitRate, 0);
  overlay.show({ ...state, status: 'unbound', analysis: null });
  await windows.at(-1).loaded();
  assert.equal(windows.at(-1).data.cacheHitRate, null);
  assert.equal(windows.at(-1).data.segments, null);
});

test('late load cannot expose a previous selection, stale estimates, or detached hover card', async t => {
  const { overlay, windows } = fixture(t);
  overlay.show(state);
  overlay.show({ visible: false });
  overlay.show({ ...state, mode: 'locked', lockSuffix: 'abc12345' });
  await windows[0].loaded();
  assert.ok(windows[0].isDestroyed() && !windows[0].isVisible());
  await windows[1].loaded();
  t.mock.timers.tick(200);
  assert.equal(windows.length, 2);
  t.mock.timers.tick(100);
  assert.equal(windows.length, 3);
  assert.ok(windows[2].ignoresMouse);
  assert.ok(overlay.owns(windows[2]));
  overlay.show({ ...state, status: 'unbound', analysis: null });
  await windows[2].loaded();
  assert.ok(windows[1].isDestroyed() && windows[2].isDestroyed() && !windows[2].isVisible());
  await windows[3].loaded();
  assert.ok(windows[3].isVisible());
  assert.equal(windows[3].data.status, 'unbound');
  for (const key of ['counts', 'total', 'used', 'capacity', 'updatedAt', 'locked']) assert.equal(windows[3].data[key], null);
  overlay.dispose();
  overlay.show(state);
  assert.ok(windows.every(win => win.isDestroyed()));
});

test('hover respects dwell, expiry, departure, movement and screen loss', async t => {
  const { overlay, windows, cursor, desktop } = fixture(t);
  overlay.show({ ...state, analysis: { ...analysis, updatedAt: time - 1799600 } });
  await windows[0].loaded();
  t.mock.timers.tick(300);
  await windows[1].loaded();
  assert.equal(windows[1].data.old, false);
  t.mock.timers.tick(100);
  assert.equal(windows[1].data.old, true);
  cursor.x = 30;
  t.mock.timers.tick(100);
  assert.ok(windows[1].isDestroyed());
  cursor.x = 440;
  t.mock.timers.tick(300);
  await windows[2].loaded();
  overlay.show({ ...state, anchor: { ...anchor, x: 120 } });
  assert.ok(windows[2].isVisible());
  assert.deepEqual(windows[2].bounds, { x: 118, y: 326, width: 344, height: 376 });
  overlay.show({ ...state, anchor: { ...anchor, x: 50 } });
  assert.ok(windows[2].isDestroyed());
  assert.equal(windows.length, 3);
  desktop.getDisplayMatching = () => ({ workArea: { ...rect, x: -1400 } });
  desktop.emit('display-removed');
  assert.ok(windows[0].isDestroyed());
});

test('the visible right-aligned strip alone triggers hover and centers the card', async t => {
  const { overlay, windows, cursor } = fixture(t);
  overlay.show({ ...state, anchor: { ...anchor, width: 280 } });
  const [strip] = windows;
  await strip.loaded();
  const { ipc, mainFrame } = strip.webContents;
  const report = (width, frame = mainFrame) => ipc.emit('context-bar:width', { senderFrame: frame }, width);
  report(160);
  report(280, {});
  for (const invalid of ['280', null, 1000, -1, 0, Infinity, NaN]) report(invalid);
  for (cursor.x of [310, 369]) t.mock.timers.tick(400);
  assert.equal(windows.length, 1, 'unused space to the left is inert');
  Object.assign(cursor, { x: 371, y: 713 });
  t.mock.timers.tick(400);
  assert.equal(windows.length, 1, 'transparent corner is inert');
  Object.assign(cursor, { x: 370, y: 724 });
  t.mock.timers.tick(300);
  await windows[1].loaded();
  assert.equal(windows[1].bounds.x + windows[1].bounds.width / 2, 450);
  cursor.x = 529;
  t.mock.timers.tick(100);
  assert.ok(windows[1].isVisible());
  report(220);
  assert.equal(windows[1].bounds.x + windows[1].bounds.width / 2, 420);
  cursor.x = 300;
  t.mock.timers.tick(100);
  assert.ok(windows[1].isDestroyed());
  report(280);
  t.mock.timers.tick(300);
  assert.equal(windows.length, 3);
});

test('the visible strip and its card recover a lost topmost state without repeatedly raising healthy windows', async t => {
  const { overlay, windows } = fixture(t);
  overlay.show(state);
  const [strip] = windows;
  await strip.loaded();
  t.mock.timers.tick(300);
  const card = windows[1];
  await card.loaded();
  assert.equal(strip.restoreAttempts + card.restoreAttempts, 0);
  strip.topmost = card.topmost = false;
  t.mock.timers.tick(1000);
  assert.ok(strip.isAlwaysOnTop() && card.isAlwaysOnTop());
  t.mock.timers.tick(3000);
  assert.equal(strip.restoreAttempts + card.restoreAttempts, 2);
  assert.equal(windows.length, 2);
});

test('wake repairs the visible layer and a later shell reset without reviving closed windows', async t => {
  const { overlay, windows, cursor, powerMonitor } = fixture(t);
  cursor.y = 0;
  overlay.show(state);
  const [strip] = windows;
  await strip.loaded();
  strip.topmost = false;
  powerMonitor.emit('resume');
  assert.equal(strip.isAlwaysOnTop(), true);
  strip.topmost = false;
  t.mock.timers.tick(500);
  assert.equal(strip.isAlwaysOnTop(), true);
  strip.topmost = false;
  powerMonitor.emit('unlock-screen');
  assert.equal(strip.isAlwaysOnTop(), true);
  overlay.close();
  powerMonitor.emit('resume');
  t.mock.timers.tick(1200);
  assert.equal(powerMonitor.listenerCount('resume') + powerMonitor.listenerCount('unlock-screen'), 0);
  assert.ok(strip.isDestroyed() && windows.length === 1);
});

test('a failed layer change is retried at a bounded rate and never turns following into topmost', async t => {
  const { overlay, windows, powerMonitor, cursor } = fixture(t, () => ({ place: () => true, clear: () => true }));
  cursor.y = 0;
  overlay.show(state);
  const [strip] = windows;
  await strip.loaded();
  strip.topmost = false;
  strip.shellBusy = true;
  t.mock.timers.tick(2000);
  assert.ok(strip.restoreAttempts > 0 && strip.restoreAttempts <= 4);
  strip.shellBusy = false;
  t.mock.timers.tick(1000);
  assert.ok(strip.isAlwaysOnTop());
  overlay.show({ ...state, layer: { windowId: '11:22', background: false } });
  const next = windows.at(-1);
  await next.loaded();
  powerMonitor.emit('resume');
  t.mock.timers.tick(1500);
  assert.ok(next.isVisible() && !next.isAlwaysOnTop() && strip.isDestroyed());
});

test('window following stays non-topmost, rejects an obscured popup and rechecks the layer', async t => {
  let valid = true, cover = false;
  const { overlay, windows, powerMonitor } = fixture(t, () => ({
    place: () => valid, local: () => 33,
    clear: (_, area, skip, partial) => !partial || !cover
  }));
  const followed = { ...state, layer: { windowId: '11:22', background: true } };
  overlay.configure({ followWindow: true });
  overlay.show(followed);
  const strip = windows[0];
  assert.equal(strip.options.alwaysOnTop, false);
  await strip.loaded();
  assert.equal(strip.opacity, 1);
  assert.ok(!JSON.stringify(strip.data).includes('11:22'));
  t.mock.timers.tick(300);
  await windows[1].loaded();
  assert.ok(windows[1].isVisible() && !windows[1].options.alwaysOnTop);
  powerMonitor.emit('unlock-screen');
  t.mock.timers.tick(600);
  assert.ok(!strip.isAlwaysOnTop() && !windows[1].isAlwaysOnTop());
  cover = true;
  t.mock.timers.tick(100);
  assert.ok(windows[1].isDestroyed() && strip.isVisible());
  valid = false;
  t.mock.timers.tick(100);
  assert.ok(!strip.isVisible());
  valid = true;
  t.mock.timers.tick(1200);
  assert.ok(strip.isVisible());
  overlay.show(state);
  assert.ok(strip.isDestroyed());
  assert.equal(windows.at(-1).options.alwaysOnTop, true);
});

test('following with unavailable native ordering never repairs topmost or falls back in the background', async t => {
  const { overlay, windows, powerMonitor, cursor } = fixture(t, () => { throw new Error('unavailable'); });
  cursor.y = 0;
  const frame = { windowId: '11:22', background: false };
  overlay.show({ ...state, layer: frame });
  const [strip] = windows;
  await strip.loaded();
  strip.topmost = false;
  powerMonitor.emit('resume');
  t.mock.timers.tick(1500);
  assert.ok(strip.isVisible() && !strip.isAlwaysOnTop());
  overlay.show({ ...state, layer: { ...frame, background: true } });
  assert.ok(strip.isDestroyed() && windows.length === 1);
});

test('persistent coverage does not revive a closed compact strip on every heartbeat', async t => {
  const { overlay, windows } = fixture(t, () => ({
    place: () => true, local: () => 55, clear: (_, area) => area.width > 200
  }));
  const frame = { ...state, windowId: '11:22', layer: { windowId: '11:22', background: false } };
  overlay.configure({ followWindow: true });
  overlay.show(frame);
  await windows[0].loaded();
  const { ipc, mainFrame } = windows[0].webContents;
  ipc.emit('context-bar:width', { senderFrame: mainFrame }, 160);
  assert.equal(overlay.backgroundVisible(frame), false);
  overlay.close();
  assert.equal(overlay.backgroundVisible(frame), false);
  assert.equal(overlay.backgroundVisible({ ...frame, windowId: '22:33' }), true);
});

test('manual position survives a missing anchor, terminated page clears tracking', async t => {
  const { overlay, windows, desktop } = fixture(t);
  overlay.show({ ...state, anchor: null });
  assert.equal(windows.length, 0);
  overlay.configure({ manual: true, offsetX: -10 });
  await windows[0].loaded();
  assert.equal(windows[0].bounds.x, 614);
  windows[0].webContents.emit('render-process-gone');
  t.mock.timers.tick(500);
  assert.equal(desktop.getCursorScreenPoint.mock.callCount(), 0);
  assert.equal(desktop.listenerCount('display-removed'), 0);
  assert.ok(windows[0].isDestroyed());
});
