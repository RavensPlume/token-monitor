'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runtimeFixture, writeDashboardMarker } = require('../helpers/trustedPlugin');
const { createSessionPlugins, projectSessionDetail } = require('../../src/electron/renderer/dashboard/sessionPlugins');
const { Element } = require('../helpers/notchPanel');
const { exchangeRows } = require('../../src/electron/renderer/sessionDetail');

const display = { showTitles: true, locale: 'en', formatCost: n => '$' + n };

test('session projection keeps native usage and reply numbering without copying transcript fields', () => {
  const tokens = {
    input: 171, output: 332, cacheRead: 310000, cacheWrite: 10000, reasoning: 11,
    total: 320503, PRIVATE_KEY: 'PRIVATE_VALUE'
  };
  const detail = {
    sessionId: 'PRIVATE_ID', error: 'PRIVATE_PATH', settings: { PRIVATE_KEY: true },
    exchanges: [{
      startedAt: '2026-11-10T09:30:00Z', promptPreview: 'PRIVATE_PROMPT', tokens,
      turnCount: 3, tools: ['Read'], costEstimate: 0.2, unpricedTokens: 100,
      turns: [
        { tokens, tools: ['Read', 'Read'], replyText: 'PRIVATE_RESPONSE', args: 'PRIVATE_ARGS', costEstimate: 0.2 },
        { type: 'compaction-summary', tokens: { total: 0 }, costEstimate: 0, unpricedTokens: 100 },
        { tokens: { total: 0 } }
      ]
    }]
  };
  const [native] = exchangeRows(detail);
  const data = projectSessionDetail(detail, display);
  const [row] = data.rows;
  assert.equal(data.locale, 'en');
  assert.equal(row.title, 'PRIVATE_PROMPT');
  assert.equal(row.isPrompt, true);
  assert.equal(row.subtitle, native.subtitle);
  assert.equal(row.startTime, native.startTime);
  assert.equal(row.value, 320503);
  assert.equal(row.value, native.value);
  assert.equal(row.costText, '$0.2');
  assert.equal(row.partial, true);
  assert.deepEqual(row.turns.map(t => t.label), native.turns.map(t => t.label));
  assert.equal(row.turns.at(-1).label, 'Reply #2');
  assert.equal(row.turns[0].tools, 'Read');
  assert.deepEqual(row.turns[0].tokens, { input: 171, output: 332, cacheRead: 310000, cacheWrite: 10000, reasoning: 11 });
  assert.equal(row.turns[1].costText, null);
  assert.equal(row.turns[2].costText, null);
  assert.equal(new Set(row.turns.map(turn => turn.key)).size, 3);
  const hidden = projectSessionDetail(detail, { ...display, showTitles: false });
  assert.equal(hidden.rows[0].title, null);
  assert.equal(Object.hasOwn(hidden.rows[0], 'isPrompt'), false);
  assert.doesNotMatch(JSON.stringify(hidden), /PRIVATE/);
});

test('sorted rows keep their own pricing and distinguish unknown usage from zero', () => {
  const startedAt = '2026-11-10T09:30:00Z';
  const data = projectSessionDetail({ tokenDataUnavailable: true, exchanges: [
    { startedAt, tokens: { total: 0 }, costEstimate: 0 },
    { startedAt, tokens: { total: 7 }, costEstimate: null },
    { startedAt, tokens: { total: 7 }, costEstimate: 0.1 },
    { tokensAvailable: false, tokens: { total: 0 }, costEstimate: 0, turns: [
      { tokensAvailable: false, tokens: { input: 0, total: 0 }, costEstimate: 0 },
      { tokens: { total: 4 }, costEstimate: 0.1, unpricedTokens: 2 }
    ] },
    { tokens: { total: null }, costEstimate: NaN }
  ] }, display);
  const { rows } = data;
  assert.equal(data.tokenDataUnavailable, true);
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
  assert.equal(rows[0].title, '(session start)');
  assert.equal(rows[0].isPrompt, false);
  assert.deepEqual(rows.map(row => row.value), [7, 7, 0, null, null]);
  assert.deepEqual(rows.map(row => row.costText), [null, '$0.1', '$0', null, null]);
  assert.equal(rows[3].startTime, null);
  assert.equal(rows[3].turns[0].value, null);
  assert.equal(rows[3].turns[0].tokens.input, null);
  assert.equal(rows[3].turns[0].costText, null);
  assert.equal(rows[3].turns[1].partial, true);
  assert.equal(rows[3].turns[1].value, 4);
  assert.deepEqual(projectSessionDetail({ tokenDataUnavailable: true }, display),
    { locale: 'en', tokenDataUnavailable: true, rows: [] });
  const unavailable = projectSessionDetail({
    tokenDataUnavailable: true, exchanges: [{ tokens: { total: 0 }, costEstimate: 0 }]
  }, display);
  assert.equal(unavailable.rows[0].value, null);
  assert.equal(unavailable.rows[0].costText, null);
});

const targets = ['dashboard.session.detail'];
const ref = 'drawer-fixture/marker';
async function setup(t, safeMode = false) {
  const sourceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-drawer-test-'));
  t.after(() => fs.rmSync(sourceDirectory, { recursive: true, force: true }));
  writeDashboardMarker(sourceDirectory, [
    { id: 'page', surfaces: ['page'] },
    { id: 'replace', targets, mode: 'replace' },
    { id: 'decorate', targets, mode: 'decorate' },
    { id: 'selector', targets, mode: 'append', selector: '.grid' },
    { id: 'home', targets: ['main.home.content'], mode: 'append' }
  ]);
  const f = await runtimeFixture(t, { sourceDirectory, safeMode });
  await f.install();
  return f;
}

test('dashboard gets only additive session views', async t => {
  const { runtime, dashboard, invokeDashboard, invoke, send } = await setup(t);
  const views = () => invokeDashboard('plugins:views', { surface: 'page' });
  assert.deepEqual((await views()).views, {});
  await invoke('plugins:setEnabled', { id: 'drawer-fixture', enabled: true });
  const payload = await views();
  assert.deepEqual(Object.keys(payload.views), ['drawer-fixture/marker']);
  const refs = Object.keys(runtime.payload('page').views);
  assert.equal(refs.length, 6);
  const demands = [];
  const publish = runtime.manager.setSurfaceDemand;
  runtime.manager.setSurfaceDemand = (surface, values) => { demands.push(values); publish(surface, values); };
  send(dashboard, 'page', refs);
  assert.deepEqual(demands.at(-1), [ref]);
  for (const { channel, value } of dashboard.webContents.sent) {
    if (channel === 'plugins:views') assert.deepEqual(Object.keys(value.views), [ref]);
  }
  dashboard.hide();
  runtime.refreshWindowVisibility(dashboard);
  assert.deepEqual(demands.at(-1), []);
  dashboard.show();
  runtime.refreshWindowVisibility(dashboard);
  assert.deepEqual(demands.at(-1), [ref]);
  send(dashboard, 'page', []);
  assert.deepEqual(demands.at(-1), []);
  send(dashboard, 'page', refs);
  dashboard.destroy();
  assert.deepEqual(demands.at(-1), []);
});

test('dashboard is not a management window', async t => {
  const { invokeDashboard, handlers, event, dashboard, events } = await runtimeFixture(t);
  await assert.rejects(invokeDashboard('plugins:list'), /main window/);
  for (const channel of ['plugins:host', 'plugins:call', 'plugins:subscribe']) {
    await assert.rejects(invokeDashboard(channel), /Unknown plugin UI host/);
  }
  await assert.rejects(invokeDashboard('plugins:views', { surface: 'home' }));
  for (const from of [{ ...event(dashboard), senderFrame: {} }, { sender: dashboard.webContents }, { sender: {}, senderFrame: {} }]) {
    assert.throws(() => handlers.get('plugins:views')(from, { surface: 'page' }));
    events.get('plugins:demand')(from, { surface: 'page', refs: [ref] });
  }
  assert.deepEqual(dashboard.webContents.sent, []);
});

test('dashboard participates in cooperative release and resume', async t => {
  const f = await setup(t);
  const toggle = enabled => f.invoke('plugins:setEnabled', { id: 'drawer-fixture', enabled });
  await toggle(true);
  await f.invokeDashboard('plugins:views', { surface: 'page' });
  const actions = [];
  f.lifecycle(f.dashboard, request => {
    actions.push(request.action);
    return { loaded: true };
  }, ['drawer-fixture']);
  const demands = [];
  f.runtime.manager.setSurfaceDemand = (surface, refs) => demands.push(refs);
  f.send(f.dashboard, 'page', [ref]);
  assert.deepEqual(demands.at(-1), [ref]);
  await toggle(false);
  assert.deepEqual(actions, ['inspect', 'release']);
  assert.deepEqual(demands.at(-1), []);
  await toggle(true);
  assert.equal(actions.at(-1), 'resume');
  assert.deepEqual(demands.at(-1), []);
});

test('dashboard reclaims visible demand when disabled and re-enabled between two frames', async t => {
  const f = await setup(t);
  const toggle = enabled => f.invoke('plugins:setEnabled', { id: 'drawer-fixture', enabled });
  await toggle(true);
  const demands = [];
  f.runtime.manager.setSurfaceDemand = (surface, refs) => demands.push(refs);
  const document = {
    addEventListener() {}, removeEventListener() {},
    createElement(tag) {
      const node = new Element(tag);
      node.getClientRects = () => [{}];
      return Object.defineProperty(node, 'isConnected', { get: () => !!node.parentNode });
    }
  };
  let frame;
  const window = {
    requestAnimationFrame(fn) { frame = fn; return 1; }, cancelAnimationFrame() {},
    TokenMonitorPluginViews: require('../../src/electron/renderer/pluginViews'),
    TokenMonitorPluginContent: require('../../src/electron/renderer/pluginContent'),
    TokenMonitorPluginUi: { createHost: () => ({
      mount: (_node, _view, context) => context.onMountStatus(true),
      sweep() {}, unmount() {}, setVisibility() {}, dispose() {}
    }) },
    tokenMonitor: { plugins: {
      views: surface => f.invokeDashboard('plugins:views', { surface }),
      onViews(fn) {
        f.dashboard.webContents.send = (channel, value) => { if (channel === 'plugins:views') fn(value); };
        return () => {};
      },
      setDemand: (surface, refs) => f.send(f.dashboard, surface, refs)
    } }
  };
  const drawer = createSessionPlugins({ window, document });
  const body = document.createElement('div'), anchor = document.createElement('div');
  body.append(anchor);
  drawer.show(anchor, () => ({ rows: [] }));
  await new Promise(setImmediate);
  frame();
  assert.deepEqual(demands.at(-1), [ref]);
  await toggle(false);
  assert.equal(body.children.length, 1);
  assert.deepEqual(demands.at(-1), []);
  await toggle(true);
  assert.equal(body.children.length, 2);
  frame();
  assert.deepEqual(demands.at(-1), [ref]);
  const count = demands.length;
  frame();
  assert.equal(demands.length, count, 'a demand echo must not trigger another publication');
  await drawer.dispose();
  assert.deepEqual(demands.at(-1), []);
});

test('safe mode never activates the marker', async t => {
  const { invoke, invokeDashboard } = await setup(t, true);
  await invoke('plugins:setEnabled', { id: 'drawer-fixture', enabled: true });
  const payload = await invokeDashboard('plugins:views', { surface: 'page' });
  assert.deepEqual(payload.views, {});
});
