'use strict';
const { app, BrowserWindow, ipcMain, protocol, session } = require('electron');
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { writeDashboardMarker } = require('../tests/helpers/trustedPlugin');
const { createSessionFixture, testSessionTurns } = require('./dashboard-session-fixture.cjs');

function pathOption(flag) {
  const index = process.argv.indexOf(flag);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  assert.ok(value && !value.startsWith('--'), flag + ' requires a path');
  return path.resolve(value);
}
const root = pathOption('--asar') || path.resolve(__dirname, '..');
const packageFile = pathOption('--package');
const electronDir = path.join(root, 'src/electron');
const { createPluginRuntime, registerPluginScheme } = require(path.join(electronDir, 'plugins/runtime'));
const { contentSecurityPolicyForRequest } = require(path.join(electronDir, 'contentSecurityPolicy'));
const { exchangeRows } = require(path.join(electronDir, 'renderer/sessionDetail'));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-trusted-dashboard-'));
app.setPath('userData', path.join(scratch, 'profile'));
registerPluginScheme(protocol);
const source = packageFile || path.join(scratch, 'source');
if (!packageFile) writeDashboardMarker(source);
const deadline = setTimeout(() => { console.error('Dashboard fixture deadline'); app.exit(1); }, 60000);

async function run() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: {
      ...details.responseHeaders,
      'Content-Security-Policy': [contentSecurityPolicyForRequest(details)]
    } });
  });
  const locale = packageFile ? 'zh-CN' : 'en';
  let settings = { pluginsEnabled: true, pluginStates: {}, dashboardStageView: '2d', locale };
  const persist = patch => { settings = { ...settings, ...patch }; };
  const webPreferences = { preload: path.join(electronDir, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true };
  const main = new BrowserWindow({ show: false, webPreferences });
  const dashboard = new BrowserWindow({
    width: 1100, height: 850, useContentSize: true, webPreferences,
    show: false, focusable: false, skipTaskbar: true, opacity: 0
  });
  dashboard.setIgnoreMouseEvents(true);
  dashboard.showInactive();
  const runtime = createPluginRuntime({
    electron: {
      app, BrowserWindow, ipcMain,
      session: {
        defaultSession: session.defaultSession,
        fromPartition: () => ({ fetch: async () => Response.json({ format: 1, title: 'Offline fixture', plugins: [] }) })
      },
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [source] }) }
    },
    userDataDir: scratch, env: {}, getSettings: () => settings, getContext: () => ({}), getLocale: () => locale,
    persistPluginStates: pluginStates => persist({ pluginStates }), persistManagementSettings: persist, applySettingsPatch: persist,
    isMainSender: event => event.sender === main.webContents,
    isDashboardSender: event => event.sender === dashboard.webContents
  });
  const manage = expression => main.webContents.executeJavaScript('tokenMonitor.plugins.' + expression);
  const js = expression => dashboard.webContents.executeJavaScript(expression).catch(error => {
    throw new Error('Dashboard script failed: ' + expression.slice(0, 180), { cause: error });
  });
  const ready = new Promise(resolve => ipcMain.once('dashboard:ready', resolve));
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('app:getInfo', () => ({ platform: process.platform }));
  ipcMain.handle('appearance:getNativeMaterial', () => ({ colorScheme: 'light' }));
  for (const channel of ['stream:status', 'stats:get', 'dashboard:getHistory']) {
    ipcMain.handle(channel, () => null);
  }
  let detailCalls = 0;
  const fixture = createSessionFixture();
  ipcMain.handle('session:getDetail', (_, { sessionId }) => {
    detailCalls++;
    if (packageFile) return fixture.getDetail(sessionId);
    return { found: true, exchanges: [{ promptPreview: 'PRIVATE_PROMPT', tokens: { input: 12, output: 8, total: 20 } }] };
  });
  let demanded = [];
  const publish = runtime.manager.setSurfaceDemand;
  runtime.manager.setSurfaceDemand = (surface, refs) => {
    if (surface === 'page') demanded = refs;
    publish(surface, refs);
  };
  const open = () => js(`openDrawer({ kind: 'session', session: {
    sessionId: 'synthetic', client: 'codex', title: 'Synthetic session', isNativeLocal: true, totalTokens: 20
  }, returnToGroup: { subagentGroup: true, title: 'Synthetic group', projectLabel: 'Project & tests' } })`);
  for (const event of ['show', 'hide']) dashboard.on(event, () => runtime.refreshWindowVisibility(dashboard));
  async function check(count, failed = false) {
    for (let i = 0; i < 150; i++) {
      const result = await js(`({
        markers: document.querySelectorAll('#dashDrawerBody #drawer-marker').length,
        slots: document.querySelectorAll('#dashDrawerBody .plugin-content').length,
        failed: document.querySelector('#dashDrawerBody .plugin-inline-error')?.textContent === 'Fixture mount failed',
        stats: document.querySelectorAll('#dashDrawerBody .dash-usage-cell').length,
        anatomy: !!document.querySelector('#dashDrawerBody .dash-drawer-composition')
      })`);
      if (result.markers === count && result.slots === (failed ? 1 : count) && result.failed === failed
        && result.stats === 2 && result.anatomy && demanded.length === count) return;
      if (i === 149) throw Error('Unexpected dashboard state ' + JSON.stringify({ count, failed, result, demanded }));
      await pause(40);
    }
  }
  try {
    await runtime.start();
    await main.loadURL('about:blank');
    await dashboard.loadFile(path.join(electronDir, 'renderer/dashboard/dashboard.html'));
    await ready;
    await js(`(() => {
      const api = window.TokenMonitorDashboardSessionPlugins;
      const project = api.projectSessionDetail;
      window.projections = 0;
      api.projectSessionDetail = (...args) => { window.projections++; return project(...args); };
    })()`);
    const preview = await manage(packageFile ? "importPackage('file')" : "importPackage('directory')");
    await manage(`install(${JSON.stringify(preview.token)})`);
    if (packageFile) {
      return await testSessionTurns({
        fixture, dashboard, js, manage, exchangeRows, safeMode: runtime.safeMode,
        demand: () => demanded, reads: () => detailCalls
      });
    }
    await open();
    await check(0);
    assert.equal(detailCalls, 1);
    assert.equal(await js('window.projections'), 0);
    console.log('PASS installed but disabled, native grid and token breakdown only');
    await manage("setEnabled('drawer-fixture',true)");
    if (runtime.safeMode) {
      await check(0);
      assert.equal(await js('window.markerMounts || 0'), 0);
      console.log('PASS safe mode never activated the marker');
      return;
    }
    await check(1);
    assert.equal(await js('window.markerMounts'), 1);
    assert.equal(await js('window.projections'), 1);
    assert.equal(await js("document.querySelector('#drawer-marker').textContent"), 'dashboard.session.detail');
    assert.deepEqual(demanded, ['drawer-fixture/marker']);
    console.log('PASS enabled, one marker and one visible reference');
    dashboard.hide();
    await check(0);
    dashboard.showInactive();
    await check(1);
    console.log('PASS hide released the marker and demand, show restored both');
    await js('closeDrawer()');
    await check(0);
    await js('window.failMarker = true');
    await open();
    await check(0, true);
    assert.equal(await js("document.querySelector('.dash-drawer-body .dash-drawer-composition').checkVisibility()"), true);
    console.log('PASS failed mount preserved native content without visible demand');
    await js('window.failMarker = false');
    await open();
    await check(1);
    const file = path.join(source, 'manifest.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), version: '1.1.0' }));
    const update = await manage("importPackage('directory')");
    const before = await js('window.markerMounts');
    await manage(`install(${JSON.stringify(update.token)}, { trustUpdate: true })`);
    await check(1);
    assert.equal(await js('window.markerMounts'), before + 1);
    console.log('PASS trusted update mounted the new revision once');
    const beforeToggle = detailCalls;
    assert.equal(await js("document.querySelector('#drawer-marker').dataset.preview"), 'PRIVATE_PROMPT');
    dashboard.webContents.send('settings:push', { sessionTitlesEnabled: false });
    assert.equal(await js("document.querySelector('#dashDrawerBody .dash-drawer-back').textContent"), '← Project & tests');
    assert.match(await js('state.drawer.detailBaseGrid'), /Project &amp; tests/);
    assert.doesNotMatch(await js('els.drawerBody.innerHTML'), /PRIVATE_PROMPT/);
    await check(1);
    assert.doesNotMatch(await js('JSON.stringify(window.markerData)'), /PRIVATE_PROMPT/);
    dashboard.webContents.send('settings:push', { sessionTitlesEnabled: true });
    await check(1);
    assert.equal(await js("document.querySelector('#drawer-marker').dataset.preview"), 'PRIVATE_PROMPT');
    assert.equal(detailCalls, beforeToggle);
    console.log('PASS title changes reprojected the same detail without extra reads');
    dashboard.webContents.send('settings:push', { sessionTitlesEnabled: false });
    await check(1);
    await manage("setEnabled('drawer-fixture',false)");
    await check(0);
    assert.equal(await js("document.querySelectorAll('#drawer-marker').length"), 0);
    await manage("setEnabled('drawer-fixture',true)");
    await check(1);
    await manage("setEnabled('drawer-fixture',false)");
    await check(0);
    console.log('PASS title redaction then disable left no copied marker or demand');
  } finally {
    await runtime.dispose();
  }
}

app.whenReady().then(run).then(() => {
  clearTimeout(deadline);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
