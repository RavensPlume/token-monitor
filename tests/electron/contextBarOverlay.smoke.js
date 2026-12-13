'use strict';

// Manual Windows acceptance. Run with Electron and a temporary --user-data-dir.
// No desktop capture, real pointer queries, UI automation, or session access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow, nativeTheme, screen } = require('electron');
const { createContextBarOverlay } = require('../../src/electron/contextBar/overlay');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

async function run() {
  const output = process.env.OVERLAY_EVIDENCE || path.join(app.getPath('userData'), 'evidence');
  fs.mkdirSync(output, { recursive: true });
  const workArea = screen.getPrimaryDisplay().workArea;
  const { x, y, width, height } = workArea;
  assert.ok(width >= 400 && height >= 540);
  const rect = screen.dipToScreenRect(null, workArea);
  const errors = [];
  const cursor = { x, y };
  const overlay = createContextBarOverlay({
    electron: {
      nativeTheme,
      screen: {
        getCursorScreenPoint: () => cursor,
        screenToDipRect: screen.screenToDipRect.bind(screen),
        dipToScreenRect: screen.dipToScreenRect.bind(screen),
        getDisplayMatching: screen.getDisplayMatching.bind(screen),
        on: screen.on.bind(screen),
        removeListener: screen.removeListener.bind(screen)
      },
      BrowserWindow: function (options) {
        const win = new BrowserWindow(options);
        win.setOpacity(0);
        win.on('focus', () => errors.push('window focused'));
        win.webContents.on('console-message', details => {
          if (details.level === 'error') errors.push(details.message);
        });
        return win;
      }
    },
    logger: message => errors.push(message)
  });

  async function snapshot(name, type) {
    for (let attempt = 0; attempt < 100; attempt++) {
      assert.deepEqual(errors, []);
      const win = BrowserWindow.getAllWindows().find(w => w.isVisible() && (type === 'strip' ? w.getBounds().height < 100 : w.getBounds().height > 100));
      if (win) {
        assert.ok(!win.isFocusable(), name + ': focusable ' + type);
        assert.ok(!win.isFocused(), name + ': focused ' + type);
        assert.ok(win.isAlwaysOnTop(), name + ': window not topmost ' + type);
        assert.ok(overlay.owns(win));
        const result = await win.webContents.executeJavaScript(`
          (() => {
            const root = document.querySelector('.${type}');
            if (!root) return null;
            const box = root.getBoundingClientRect();
            const overflow = [...root.querySelectorAll('span')].filter(node => {
              const bounds = node.getBoundingClientRect();
              return bounds.width && (bounds.left < box.left - 1 || bounds.right > box.right + 1 || bounds.bottom > box.bottom + 1);
            });
            return {
              viewportWidth: innerWidth, viewportHeight: innerHeight, scale: devicePixelRatio,
              text: root.innerText, overflow: overflow.map(node => node.className), height: box.height, width: box.width,
              readouts: [...root.querySelectorAll('.readouts > span')].map(node => {
                const style = getComputedStyle(node);
                return [style.fontWeight, style.color];
              }),
              labels: [...root.querySelectorAll('.readouts .metric-label')].map(node =>
                [node.textContent, Number(getComputedStyle(node).fontWeight)]),
              isolated: typeof require === 'undefined' && typeof process === 'undefined' &&
                Object.keys(window.contextBar).join() === 'onDisplay'
            };
          })()
        `);
        if (!result) continue;
        assert.equal(result.isolated, true);
        assert.deepEqual(result.overflow, [], name + ': ' + result.overflow);
        if (type === 'strip' && name === 'window') {
          assert.equal(result.readouts.length, 3);
          assert.deepEqual(result.labels.map(([text]) => text), ['命中', '占用']);
          assert.ok(result.labels.every(([, weight]) => weight > Number(result.readouts[0][0])));
        }
        for (const style of result.readouts) {
          assert.deepEqual(style, result.readouts[0], name + ': keep the three readouts visually balanced');
          assert.ok(Number(style[0]) > 400 && Number(style[0]) < 600, name + ': medium-weight readout');
        }
        await wait(65);
        if (type === 'strip') {
          assert.ok(Math.abs(result.height - 24) < 0.01);
          // A full frame may be resampled to its rounded DIP bounds (e.g.
          // at 225%). Capture below the strip at the actual CSS boundary.
          if (result.viewportHeight > 24) {
            const tail = await win.webContents.capturePage({
              x: 0, y: 24, width: result.viewportWidth, height: result.viewportHeight - 24
            });
            assert.ok(!tail.isEmpty());
            assert.ok(tail.toBitmap().every(byte => byte === 0), 'unexpected paint below toolbar');
          }
        }
        const image = type === 'strip'
          ? await win.webContents.capturePage({ x: 0, y: 0, width: result.viewportWidth, height: 24 })
          : await win.webContents.capturePage();
        assert.ok(!image.isEmpty());
        if (type === 'strip') assert.ok(Math.abs(image.getSize().height - 24 * result.scale) <= 1);
        fs.writeFileSync(path.join(output, name + '-' + type + '.png'), image.toPNG());
        console.log(name, type, JSON.stringify(win.getBounds()), image.getSize());
        return result.text;
      }
      await wait(30);
    }
    console.log(BrowserWindow.getAllWindows().map(w => [w.isVisible(), w.getBounds(), w.getContentBounds()]));
    throw Error('Timed out for ' + name + ' ' + type);
  }

  const sample = {
    total: 20000,
    counts: { toolOutput: 8321, user: 4200, assistant: 3795, toolCall: 2400, instructions: 1284 },
    context: { contextTokens: 27912, contextWindow: 258400 },
    metrics: { tokPerSec: 47.2, cacheHitRate: 0.975, sampledAt: Date.now() },
    reasons: [], updatedAt: Date.now()
  };

  async function scenario(name, theme, status, analysis, options = {}) {
    const w = options.width || 300;
    const anchor = screen.dipToScreenRect(null, { x: x + width - w - 32, y: y + height - 56, width: w, height: 28 });
    const frame = options.small ? screen.dipToScreenRect(null, { x: x + width - 305, y, width: 305, height }) : rect;
    overlay.configure({ theme, language: options.language, ...options.preferences });
    const locked = options.locked;
    const suffix = options.suffix || 'a3c04f91';
    overlay.show({ visible: true, status, analysis, rect: frame, anchor, mode: locked ? 'locked' : 'auto', lockSuffix: locked ? suffix : null });
    const text = await snapshot(name, 'strip');
    if (analysis?.counts && !locked) assert.doesNotMatch(text, /自动|部分|Auto|Partial/);
    if (name === 'window') {
      for (const label of ['47.2 tok/s', '97.5%', '50.0%']) assert.ok(text.includes(label), text);
    }
    if (options.compact) {
      assert.equal(text.trim(), '', name + ': no numeric labels on compact strips');
    } else if (locked) assert.ok(text.includes(suffix));
    const bounds = BrowserWindow.getAllWindows()[0].getBounds();
    Object.assign(cursor, { x: bounds.x + bounds.width - 24, y: bounds.y + 12 });
    const detail = await snapshot(name, 'card');
    if (locked) assert.ok(detail.includes(suffix));
    if (options.compact) {
      assert.ok(detail.includes('tok/s') && detail.includes('97.5%'), detail);
      assert.ok(detail.includes('10.8%') || options.large, detail);
    }
    const boxes = BrowserWindow.getAllWindows().map(win => win.getBounds());
    const bar = boxes.find(b => b.height < 100);
    const panel = boxes.find(b => b.height > 100);
    const gap = bar.y - panel.y - panel.height;
    const margin = await BrowserWindow.getAllWindows().find(w => w.getBounds().height > 100)
      .webContents.executeJavaScript("parseFloat(getComputedStyle(document.querySelector('.card')).marginBottom)");
    assert.ok(Math.abs(gap + margin - 16) <= 2, name + ': visible panel gap=' + (gap + margin));
    if (name === 'window') {
      const offset = panel.x + panel.width / 2 - bar.x - bar.width / 2;
      assert.ok(Math.abs(offset) <= 2, 'panel center offset=' + offset);
    }
    if (name === 'window') {
      const win = BrowserWindow.getAllWindows().find(w => w.getBounds().height > 100);
      const values = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.category')].map(row =>
        [...row.querySelectorAll('.label,.percent,.count')].map(n=>n.textContent))`);
      assert.deepEqual(values[0], ['工具输出', '20.0%', '≈ 40,000']);
      assert.deepEqual(values[5], ['其他', '10.0%', '≈ 20,000']);
      assert.deepEqual(values[6], ['未使用', '50.0%', '100,000']);
      assert.match(detail, /差额/);
    } else if (name === 'no-window') {
      assert.ok(detail.includes('容量未知'));
      assert.equal(await BrowserWindow.getAllWindows().find(w => w.getBounds().height > 100)
        .webContents.executeJavaScript('document.querySelectorAll(".track").length'), 0);
    } else if (options.large) {
      assert.ok(detail.includes('88.9%') && detail.includes('<0.1%') && detail.includes('scaled'), detail);
    } else if (options.noWindow) {
      assert.ok(detail.includes('20,000') && !detail.includes('%'));
    } else if (analysis?.counts) {
      assert.ok(detail.includes('3.2%'), detail);
      assert.ok(detail.includes('27,912 / 258,400'));
      assert.ok(detail.includes('230,488') && detail.includes('7,912'));
    } else assert.ok(!detail.includes('%') && !detail.includes('20,000'));
    Object.assign(cursor, { x, y });
    await wait(160);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    overlay.show({ visible: false });
    assert.equal(BrowserWindow.getAllWindows().length, 0);
  }

  try {
    const anchor = screen.dipToScreenRect(null, { x: x + width - 332, y: y + height - 56, width: 300, height: 28 });
    const target = { visible: true, rect, anchor, mode: 'auto', lockSuffix: null };
    overlay.configure({ theme: 'light' });
    overlay.show({ ...target, status: 'loading', analysis: null });
    assert.match(await snapshot('loading', 'strip'), /读取中/);
    const [strip] = BrowserWindow.getAllWindows();
    const initialWidth = strip.getBounds().width;
    overlay.configure({ theme: 'dark' });
    overlay.show({ ...target, status: 'estimated', analysis: sample });
    await wait(100);
    assert.equal(BrowserWindow.getAllWindows()[0], strip);
    assert.ok(strip.getBounds().width > initialWidth + 100);
    assert.ok(await strip.webContents.executeJavaScript('document.body.classList.contains("dark") && !!document.querySelector(".track")'));
    const colors = () => strip.webContents.executeJavaScript(`(() => {
      const color = selector => getComputedStyle(document.querySelector(selector)).color;
      const value = document.querySelector('.used .usage-value');
      return {
        text: value?.textContent, value: value ? getComputedStyle(value).color : color('.used'),
        label: color('.used .metric-label'), ink: color('.rate'),
        cacheLabel: color('.cache .metric-label'), cache: color('.cache'),
        width: document.querySelector('.track').getBoundingClientRect().width
      };
    })()`);
    for (const theme of ['light', 'dark']) {
      const prefs = { theme, language: 'zh-CN', showUsageWarning: true, usageThreshold: 85 };
      const anchor = screen.dipToScreenRect(null, { x: x + 10, y: y + height - 56, width: 370, height: 28 });
      overlay.configure(prefs);
      overlay.show({ ...target, anchor, status: 'estimated', analysis: {
        ...sample, context: { contextWindow: 25000, contextTokens: 21250 }
      } });
      await wait(120);
      await snapshot('warning-' + theme, 'strip');
      const { value, ...warning } = await colors();
      assert.equal(warning.label, warning.ink, 'the usage label must stay neutral');
      assert.equal(warning.text, '85.0%');
      assert.notEqual(value, warning.ink, 'only the percentage should change color');
      overlay.configure({ ...prefs, showUsageWarning: false });
      await wait(120);
      await snapshot('normal-' + theme, 'strip');
      const { value: normalValue, ...normal } = await colors();
      assert.equal(normalValue, normal.ink);
      assert.deepEqual(normal, warning);
    }
    const levels = [[], ['used'], ['cache', 'used'], ['rate', 'cache', 'used']];
    for (const [width, count] of [[370, 3], [270, 2], [180, 1], [110, 0], [84, 0], [180, 1], [270, 2], [370, 3]]) {
      const resized = screen.dipToScreenRect(null, { x: x + 10, y: y + height - 56, width, height: 28 });
      overlay.show({ ...target, anchor: resized, status: 'estimated', analysis: sample });
      await wait(100);
      assert.equal(BrowserWindow.getAllWindows()[0], strip);
      const result = await strip.webContents.executeJavaScript(`({
        viewport: innerWidth,
        pill: document.querySelector('.strip').getBoundingClientRect().toJSON(),
        visible: [...document.querySelectorAll('.readouts > span')].filter(el => el.checkVisibility()).map(el => el.className),
        dividers: [...document.querySelectorAll('.readouts > span')].filter(el => el.checkVisibility())
          .map(el => parseFloat(getComputedStyle(el).borderLeftWidth) > 0),
        width: document.querySelector('.strip .track').getBoundingClientRect().width,
        segments: [...document.querySelectorAll('.strip .track > span')].map(n => Number(n.style.flexGrow))
      })`);
      assert.deepEqual(result.visible, levels[count], 'priority at ' + width);
      assert.deepEqual(result.dividers, levels[count].map((_, i) => i > 0), 'no leading divider');
      assert.ok(Math.abs(result.pill.right - result.viewport) <= 1);
      await snapshot('step-' + count, 'strip');
      assert.ok(result.width >= 60, 'preserve color track at ' + width);
      assert.deepEqual(result.segments, [8321, 4200, 3795, 2400, 1284, 7912, 230488]);
    }
    const oneMetric = screen.dipToScreenRect(null, { x: x + 10, y: y + height - 56, width: 180, height: 28 });
    for (let mask = 0; mask < 8; mask++) {
      overlay.configure({ theme: 'light', showSpeed: !!(mask & 1), showCache: !!(mask & 2), showUsage: !!(mask & 4) });
      await wait(100);
      const result = await strip.webContents.executeJavaScript(`({
        visible: [...document.querySelectorAll('.readouts > span')].filter(el => el.checkVisibility()).map(el => el.className),
        viewport: innerWidth, pill: document.querySelector('.strip').getBoundingClientRect().toJSON()
      })`);
      assert.deepEqual(result.visible, ['rate', 'cache', 'used'].filter((_, i) => mask & (1 << i)));
      assert.ok(Math.abs(result.pill.right - result.viewport) <= 1);
      if (mask === 0) {
        assert.equal(Math.round(result.pill.width), 160);
        await snapshot('right', 'strip');
        const box = strip.getBounds();
        Object.assign(cursor, { x: box.x + 100, y: box.y + 10 });
        await wait(420);
        assert.equal(BrowserWindow.getAllWindows().length, 1, 'inert left margin');
        Object.assign(cursor, { x, y });
      }
      overlay.show({ ...target, anchor: oneMetric, status: 'estimated', analysis: sample });
      await wait(100);
      const single = await strip.webContents.executeJavaScript(
        "[...document.querySelectorAll('.readouts > span')].filter(el => el.checkVisibility()).map(el => el.className)");
      assert.deepEqual(single, mask & 4 ? ['used'] : mask & 2 ? ['cache'] : mask & 1 ? ['rate'] : [], 'mask ' + mask);
      overlay.show({ ...target, status: 'estimated', analysis: sample });
    }
    overlay.show({ ...target, status: 'partial', analysis: { ...sample, context: null } });
    for (const showSpeed of [false, true]) {
      overlay.configure({ theme: 'light', showSpeed, showCache: false, showUsage: false });
      await wait(100);
      const result = await strip.webContents.executeJavaScript(`(() => {
        const bar = document.querySelector('.strip');
        const box = bar.getBoundingClientRect();
        return { text: bar.innerText, right: box.right, width: box.width, viewport: innerWidth };
      })()`);
      assert.ok(result.text.includes(showSpeed ? 'tok/s' : '容量未知'));
      assert.ok(result.width < 160 && Math.abs(result.right - result.viewport) <= 1, 'unknown capacity stays snug');
    }
    overlay.close();
    assert.ok(strip.isDestroyed());
    await scenario('window', 'light', 'partial', {
      ...sample, total: 80000,
      counts: { toolOutput: 40000, user: 10000, assistant: 15000, toolCall: 5000, instructions: 10000 },
      context: { contextTokens: 100000, contextWindow: 200000 }, reasons: ['image', 'reasoning']
    }, { width: 370 });
    await scenario('no-window', 'light', 'partial', { ...sample, context: null, metrics: null });
    await scenario('light', 'light', 'estimated', sample);
    await scenario('dark-locked', 'dark', 'partial', { ...sample, reasons: ['image', 'reasoning', 'metadata'] }, { locked: true, width: 370 });
    await scenario('unbound', 'light', 'unbound', null);
    await scenario('narrow', 'dark', 'estimated', sample, { width: 84, compact: true });
    await scenario('compact', 'light', 'estimated', sample, { width: 225, compact: true,
      preferences: { showSpeed: false, showCache: false, showUsage: false } });
    await scenario('compact-lock', 'dark', 'estimated', sample, { width: 86, compact: true, locked: true });
    await scenario('english-locked', 'light', 'partial', { ...sample, updatedAt: Date.now() - 7200000, reasons: ['image', 'reasoning', 'metadata'] }, { width: 120, locked: true, compact: true, language: 'en' });
    await scenario('unknown', 'dark', 'unavailable', { ...sample, total: null, counts: null, context: null, reasons: ['compaction'] });
    await scenario('missing', 'light', 'lock-missing', null, { locked: true });
    await scenario('small-english', 'light', 'partial', {
      ...sample, total: 999999999,
      counts: { toolOutput: 999999998, user: 1, assistant: 0, toolCall: 0, instructions: 0 },
      context: { contextTokens: 111111111, contextWindow: 999999999 },
      reasons: ['reasoning', 'metadata', 'unknown', 'compaction', 'rollback']
    }, { width: 82, small: true, language: 'en', large: true, compact: true });
    await scenario('small-locked', 'dark', 'partial', {
      ...sample, reasons: ['reasoning', 'metadata', 'unknown', 'compaction', 'rollback']
    }, { width: 120, small: true, locked: true, compact: true });
    await scenario('long-code', 'dark', 'unavailable', {
      ...sample, total: null, counts: null, reasons: ['rollback']
    }, { width: 157, small: true, locked: true, suffix: 'DDDDDDDD', language: 'en' });
    for (const language of ['zh-CN', 'zh-TW', 'ko', 'ja', 'es', 'pt-BR', 'en']) {
      const small = { width: 82, small: true, language };
      await scenario(language + '-small', 'light', 'partial', {
        ...sample, reasons: ['reasoning', 'metadata', 'unknown']
      }, { ...small, compact: true });
      await scenario(language + '-unbound', 'dark', 'unbound', null, small);
      await scenario(language + '-no-window', 'light', 'partial', {
        ...sample, context: null, metrics: null
      }, { ...small, noWindow: true });
    }
    assert.deepEqual(errors, []);
    console.log('PASS', process.versions.electron, 'scale', screen.getPrimaryDisplay().scaleFactor);
  } finally {
    overlay.dispose();
  }
}

app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
