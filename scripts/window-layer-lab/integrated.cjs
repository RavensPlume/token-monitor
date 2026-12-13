'use strict';

const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { BrowserWindow, screen, nativeTheme } = require('electron');
const os = require('./windows.cjs');

// Real production window management. Simulated cursor, toolbar and token
// data. Keep all test windows transparent, even after an order check passes.
module.exports = async function integrated({ box, t, c, pid, coverAbove, request, record }) {
  const base = process.env.TM_TEST_ASAR || path.resolve(__dirname, '../..');
  const { createContextBarOverlay } = require(path.join(base, 'src/electron/contextBar/overlay'));
  const { createWindowLayer } = require(path.join(base, 'src/electron/contextBar/windowLayer'));
  let cursor = { x: 0, y: 0 };
  const windows = [];
  let focused = false;
  // Test the native order against the real desktop. For the controlled
  // hover checks, count only our peer's window as an obstruction.
  const desktop = createWindowLayer();
  const fixture = createWindowLayer({ ...os, bounds: os.rect, visible: h => (h === t || h === c) && os.visible(h),
    topmost: h => os.style(h).topmost });
  let controlled = false;
  const overlay = createContextBarOverlay({ layerFactory: () => ({
    ...desktop, clear: (...args) => (controlled ? fixture : desktop).clear(...args)
  }), electron: {
    nativeTheme, screen: {
      getCursorScreenPoint: () => cursor,
      dipToScreenRect: screen.dipToScreenRect.bind(screen), screenToDipRect: screen.screenToDipRect.bind(screen),
      getDisplayMatching: screen.getDisplayMatching.bind(screen), on: screen.on.bind(screen),
      removeListener: screen.removeListener.bind(screen)
    },
    BrowserWindow: function (options) {
      const win = new BrowserWindow({ ...options, opacity: 0 });
      win.on('focus', () => { focused = true; });
      win.setOpacity(0);
      win.setOpacity = v => { win.requestedOpacity = v; };
      windows.push(win);
      return win;
    }
  } });
  const windowId = pid + ':' + t;
  const state = bounds => {
    const b = os.rect(t);
    return { visible: true, windowId, layer: { windowId, background: true }, mode: 'auto',
      rect: { x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top },
      anchor: screen.dipToScreenRect(null, { x: bounds.x + 40, y: bounds.y + bounds.height - 66, width: 300, height: 28 }),
      status: 'estimated', analysis: { total: 10, counts: { user: 2, toolOutput: 4, assistant: 2, toolCall: 1, instructions: 1 },
        context: { contextTokens: 35, contextWindow: 100 }, reasons: [], updatedAt: Date.now() } };
  };
  async function until(check, label) {
    for (let i = 0; i < 70; i++) {
      if (check()) return;
      await wait(40);
    }
    throw Error(label);
  }
  const side = { ...box, x: box.x + box.width + 12, width: 180 };
  const shown = w => !!w && !w.isDestroyed() && w.isVisible() && w.requestedOpacity === 1;
  async function measure(mode, frame) {
    await wait(450);
    const bytes = os.readBytes(), cpu = process.cpuUsage(), begin = performance.now();
    for (let i = 0; i < 5; i++) {
      await wait(1000);
      if (mode === 'follow') overlay.backgroundVisible(frame);
    }
    const { user, system } = process.cpuUsage(cpu);
    const elapsedMs = Math.round(performance.now() - begin), readKiB = (os.readBytes() - bytes) / 1024;
    const memory = await process.getProcessMemoryInfo();
    record({ stage: 'host-sample', mode, elapsedMs, readKiB, cpuMs: (user + system) / 1000,
      privateMiB: +(memory.private / 1024).toFixed(2), rssMiB: +(memory.residentSet / 1024).toFixed(2) });
  }
  try {
    await request('move', 'cover', side);
    await coverAbove();
    const first = state(box);
    await measure('idle', first);
    overlay.configure({ language: 'zh-CN' });
    overlay.show({ ...first, layer: undefined });
    await until(() => windows[0].isVisible(), 'original foreground strip');
    await measure('foreground', first);
    overlay.close();
    assert.ok(windows.shift().isDestroyed());
    overlay.configure({ followWindow: true, language: 'zh-CN' });
    overlay.show(first);
    const bar = windows[0];
    await until(() => shown(bar), 'show background strip');
    const id = os.local(bar);
    assert.ok(os.adjacent(id, t, true) && !os.style(id).topmost && os.above(c, id));
    const allowed = overlay.backgroundVisible(first);
    await measure('follow', first);
    controlled = true;
    assert.ok(overlay.backgroundVisible(first), 'clear in the controlled scene');
    const stripBounds = bar.getBounds();
    cursor = { x: stripBounds.x + stripBounds.width - 25, y: stripBounds.y + 10 };
    await until(() => shown(windows[1]), 'show detail');
    assert.ok(os.adjacent(os.local(windows[1]), id, true) && os.above(c, os.local(windows[1])));
    await request('move', 'cover', box);
    await coverAbove();
    await wait(400);
    assert.equal(overlay.backgroundVisible(first), false);
    assert.ok(os.above(c, id) && !windows.slice(1).some(shown));
    cursor = { x: 0, y: 0 };
    await request('move', 'cover', side);
    const next = { ...box, x: box.x + 24, height: box.height + 25 };
    await request('move', 'target', next);
    await until(() => !shown(bar), 'stale geometry suppressed');
    overlay.show(state(next));
    await until(() => shown(bar), 'reposition');
    assert.ok(Math.abs(bar.getBounds().x - stripBounds.x - 24) <= 2);
    await request('minimize', 'target');
    await until(() => !shown(bar), 'minimize');
    await request('restore', 'target');
    await wait(200);
    overlay.show(state(next));
    await until(() => shown(bar), 'restore');
    assert.ok(!os.style(id).topmost && os.adjacent(id, t, true));
    await request('close', 'target');
    await until(() => !shown(bar), 'target closed');
    overlay.close();
    assert.ok(windows.every(w => w.isDestroyed()) && !focused);
    record({ stage: 'integrated', packaged: !!process.env.TM_TEST_ASAR, desktopClear: allowed, controlledHover: true,
      covered: true, staleRectHidden: true, restored: true, released: true, focused });
  } finally { overlay.dispose(); }
};
