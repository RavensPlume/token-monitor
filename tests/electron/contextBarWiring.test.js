'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { fromWindow } = require('../../src/electron/contextBar/host');

const root = path.resolve(__dirname, '../..');
const entry = path.join(root, 'src/electron/main.js');
const main = fs.readFileSync(entry, 'utf8');
const page = fs.readFileSync(path.join(root, 'src/electron/renderer/dashboard/dashboard.js'), 'utf8');

test('the preload only exposes the context bar on a positively identified Windows host', () => {
  const preload = fs.readFileSync(path.join(root, 'src/electron/preload.js'), 'utf8');
  for (const platform of [undefined, 'linux', 'darwin', 'win32']) {
    let api;
    const contextBridge = { exposeInMainWorld(name, value) { if (name === 'tokenMonitor') api = value; } };
    vm.runInNewContext(preload, {
      ...(platform ? { process: { platform } } : {}),
      require: () => ({ contextBridge, ipcRenderer: {} })
    });
    assert.ok(api.getSessionDetail);
    assert.equal(Object.hasOwn(api, 'contextBar'), platform === 'win32');
    if (platform === 'win32') assert.deepEqual(Object.keys(api.contextBar).sort(), ['forget', 'onChange', 'set', 'status']);
  }
});

function snippet(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start !== -1 && end > start, from);
  return source.slice(start, end);
}

test('a warm partial preview cannot make an old all-time cost current after a switch', () => {
  const context = {
    latestUsageHost: null, usageTransformSettings: () => ({}),
    settings: {}, createUsageHost: options => options, contextBarCostAfter: 1000
  };
  vm.runInNewContext(snippet(main, 'function createElectronUsageRuntime(', 'let macDockIconApplied'), context);
  const host = context.createElectronUsageRuntime({ onUpdate: summary => summary, onPreview: summary => summary });
  const sample = { allTime: {}, updatedAt: new Date(1100).toISOString() };
  host.onPreview(sample);
  assert.equal(context.contextBarCostAfter, 1000);
  host.onUpdate({ ...sample, updatedAt: new Date(999).toISOString() });
  assert.equal(context.contextBarCostAfter, 1000);
  host.onUpdate(sample);
  assert.equal(context.contextBarCostAfter, 0);
});

test('unmanaged local account changes invalidate the source even with no tray selection', () => {
  const configs = [];
  const context = vm.createContext({
    ...require('../../src/electron/renderer/accountIdentity'),
    contextBarHost: { configure: value => configs.push(value) }, enabledTrayCodexAccounts: () => [],
    settings: { deviceId: 'pc', codexContextBar: { enabled: true } }, hubModeGeneration: 1,
    trayMenuLocale: () => 'en', quitRequested: false, latestStats: null,
    codexPresentationActiveAccountId: '', codexPresentationPendingAccountId: '', codexPresentationPendingSince: 0,
    reconcileCodexAccountSelection: ({ detectedAccountId }) => ({ activeAccountId: detectedAccountId })
  });
  vm.runInContext(snippet(main, 'let contextBarSuspended =', 'function installContextBar()')
    + snippet(main, 'function syncCodexPresentationActiveAccount()', 'function trayCodexMenuState()'), context);
  const update = (accountKey, deviceId = 'pc') => {
    const providers = [{ provider: 'codex', status: 'ok', accountKey }];
    context.latestStats = { devices: [{ deviceId, limits: { providers } }] };
    context.syncCodexPresentationActiveAccount();
  };
  update('private-a');
  context.syncContextBar();
  const first = configs.at(-1).accountGeneration;
  const costCutoff = () => vm.runInContext('contextBarCostAfter', context);
  assert.equal(costCutoff(), 0);
  configs.length = 0;
  update('private-a');
  update('private-remote', 'remote');
  update('');
  assert.equal(configs.length, 0, 'unchanged or missing samples do not restart analysis');
  update('private-b');
  assert.ok(costCutoff() > 0, 'a new account must await a newer usage snapshot');
  assert.equal(context.codexPresentationActiveAccountId, '');
  assert.equal(configs.length, 1);
  assert.ok(configs[0].accountGeneration > first);
  context.reconcileCodexAccountSelection = () => ({ activeAccountId: 'private-managed' });
  update('private-b');
  assert.equal(configs.length, 2);
  assert.ok(configs[1].accountGeneration > configs[0].accountGeneration);
  vm.runInContext('contextBarCostAfter = 0', context);
  context.settings.customScanPaths = { codex: ['alternate'] };
  context.syncContextBar();
  assert.ok(costCutoff() > 0, 'old usage is unavailable for the new scan root');
  assert.doesNotMatch(JSON.stringify(configs), /private-/);
});

test('the dashboard worker checks native file identity and keeps ambiguous details usable', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'context-detail-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, 'sessions', '2026', '12', '12');
  const id = 'bbbbbbbb-cafe-4000-8888-eeeeeeeeeeee';
  const sessionId = 'rollout-2026-12-12T00-00-00-' + id;
  const file = path.join(dir, sessionId + '.jsonl');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd: 'C:\\Fixture' } }) + '\n');
  const env = { ...process.env, USERPROFILE: home, HOME: home, CODEX_HOME: home, TOKSCALE_EXTRA_DIRS: '' };
  const read = async () => {
    const worker = new Worker(require.resolve('../../src/electron/contextBar/detailWorker'), {
      env, workerData: { client: 'codex', sessionId, period: 'total' }
    });
    try {
      const [reply] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) });
      assert.ok(reply.ok, reply.error?.message);
      assert.ok(reply.detail.found);
      assert.equal(reply.detail.canonicalSessionId, id);
      assert.equal(JSON.stringify(reply.detail).includes(home), false);
      return reply.detail;
    } finally {
      await worker.terminate();
    }
  };
  const verified = await read();
  assert.equal(verified.contextBarVerified, true);
  assert.match(verified.contextBarProof, /^[a-f0-9]{64}$/);
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, JSON.stringify({type:'session_meta',payload:{id,cwd:'C:\\Fixture',source:'subagent'}})+'\n');
  assert.equal((await read()).contextBarVerified, false);
  fs.writeFileSync(file,original);
  fs.mkdirSync(path.join(home, 'archived_sessions'));
  fs.copyFileSync(file, path.join(home, 'archived_sessions', path.basename(file)));
  assert.equal((await read()).contextBarVerified, false);
  const year=path.join(home,'sessions','2026');
  const outside=path.join(home,'linked-year');
  fs.renameSync(year,outside);
  fs.symlinkSync(outside,year,process.platform==='win32'?'junction':'dir');
  fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id,cwd:'C:\\Fixture',creator_account_id:'changed'}})+'\n');
  assert.equal((await read()).contextBarVerified,false,'detail and binding must refer to the same opened file');
});

test('detail IPC only selects the verifier on request from the enabled host, using the saved Codex roots', async () => {
  let handle;
  const settings = { codexContextBar: { enabled: false }, customScanPaths: { codex: ['trusted'] } };
  const args = { client: 'codex', sessionId: 'rollout-1', snapshotSource: 7, customScanPaths: { codex: ['bad'] } };
  const dashboard = {};
  let forgotten;
  const contextBarHost = { forget(event) { forgotten = event; }, readDetail(event, request, read) {
    assert.deepEqual(Object.keys(request), ['client', 'sessionId', 'snapshotSource']);
    return read(event === dashboard);
  } };
  vm.runInNewContext(snippet(main, "  ipcMain.handle('session:getDetail'", "  ipcMain.handle('stream:status'"), {
    ipcMain: { handle: (_, fn) => { handle = fn; } }, require: createRequire(entry),
    settings, contextBarHost, hubModeGeneration: 7, lookupModelPricing() {},
    readSessionDetailForPlatform: (request, options) => ({ request, options })
  });
  assert.equal(handle(dashboard, args).options.workerPath, undefined);
  settings.codexContextBar.enabled = true;
  const native = await handle(dashboard, args);
  assert.equal(native.options.workerPath, require.resolve('../../src/electron/contextBar/detailWorker'));
  assert.deepEqual(native.request.customScanPaths.codex, ['trusted']);
  assert.equal((await handle({}, args)).options.workerPath, undefined);
  assert.equal(await handle(dashboard, { ...args, snapshotSource: 6 }), null);
  assert.equal(forgotten, dashboard);
});

test('closing the last business window quits even when the bar is still visible', () => {
  let quits = 0;
  const windows = ['bar', 'hover', 'business'];
  const check = vm.runInNewContext(snippet(main, 'function quitIfOnlyAuxiliaryWindows()', 'function createWindow(')
    + 'quitIfOnlyAuxiliaryWindows', {
    BaseWindow: { getAllWindows: () => windows }, process: { platform: 'win32' }, edgeDockController: null,
    notchController: null, contextBarHost: { owns: win => win === 'bar' || win === 'hover' },
    quitRequested: false, mainWindowHibernated: false, app: { quit() { quits++; } }
  });
  check();
  assert.equal(quits, 0);
  windows.pop();
  check();
  assert.equal(quits, 1);
  assert.match(snippet(main, 'function createDashboardWindow(', 'async function getDashboardHistory('), /quitIfOnlyAuxiliaryWindows\(\)/);
});

test('only the Windows main frame may update preferences and unrelated paths cannot ride along', () => {
  const sender = { mainFrame: {} };
  const mainWindow = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const patch = { codexContextBar: { enabled: true } };
  const check = vm.runInNewContext(snippet(main, 'function assertContextBarSettings(', 'function dockAppearanceSettings(')
    + 'assertContextBarSettings', { mainWindow, fromWindow, process: { platform: 'win32' } });
  assert.doesNotThrow(() => check(event, patch));
  assert.throws(() => check({ ...event, senderFrame: {} }, patch));
  assert.throws(() => check({ ...event, sender: {} }, patch));
  assert.throws(() => check(event, { ...patch, customScanPaths: {} }));
  const roots = { customScanPaths: { codex: ['added-from-main'] }, clients: 'claude,codex' };
  assert.doesNotThrow(() => check(event, roots));
  assert.throws(() => check({ ...event, senderFrame: {} }, roots));
  assert.throws(() => check({ ...event, sender: {} }, roots));
  assert.equal(main.match(/assertContextBarSettings\(event, patch\);/g).length, 2);
});

test('dashboard context action only uses the current ticket, updates in place, and clears on disable', async () => {
  const calls = [];
  let button;
  const card = { querySelector: () => button, append: node => { button = node; } };
  const state = { drawer: { kind: 'session', contextBarTicket: 23, detailRequested: true } };
  const render = vm.runInNewContext(snippet(page, 'function renderContextBarAction(', '// A subscription opened')
    + 'renderContextBarAction', {
    state, t: (key, args) => args?.id || key,
    window: { tokenMonitor: { contextBar: { set: (...args) => { calls.push(args); return true; } } } },
    // The summary is present even when there is no context or cache reading.
    els: { drawerBody: { querySelector: selector => selector === '.dash-usage-summary' ? card : null } },
    document: { createElement: () => ({ dataset: {}, remove: () => { button = undefined; } }) }
  });
  render({ enabled: true, ticket: 12 });
  assert.equal(button, undefined);
  render({ enabled: true, ticket: 23, locked: false });
  assert.equal(button.id, 'codexContextBarLock');
  await button.onclick();
  render({ enabled: true, ticket: 23, locked: true, suffix: '12345678' });
  assert.equal(button.textContent, '12345678');
  assert.equal(button.dataset.suffix, '12345678');
  await button.onclick();
  assert.deepEqual(calls, [[23, true], [23, false]]);
  render({ enabled: true, ticket: 23, locked: false });
  assert.equal(button.dataset.suffix, '');
  render({ enabled: false });
  assert.equal(button, undefined);
  state.drawer.detailRequested = false;
  render({ enabled: true, ticket: 23 });
  assert.equal(button, undefined, 'an obsolete notification cannot restore a revoked action');
  state.drawer.detailRequested = true;
  state.drawer.pendingOwnershipDetail = true;
  render({ enabled: true, ticket: 23 });
  assert.equal(button, undefined, 'an unresolved owner cannot receive the action');
});

test('Windows beforePack builds both native helpers and ships the locator at its runtime path', () => {
  const { build, dependencies } = require('../../package.json');
  const hook = fs.readFileSync(path.join(root, build.beforePack), 'utf8');
  assert.match(hook, /context\.electronPlatformName !== 'win32'/);
  assert.match(hook, /buildWindowsDock\(\{ root \}\)/);
  assert.match(hook, /buildWindowsContext\(\{ root \}\)/);
  assert.ok(build.win.extraResources.some(resource => resource.from === 'build/windows-context/TokenMonitor.Context.exe'
    && resource.to === 'windows-context/TokenMonitor.Context.exe'));
  assert.ok(build.files.includes('src/electron/**/*'));
  assert.ok(dependencies['gpt-tokenizer']);
});
