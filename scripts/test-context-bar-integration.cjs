'use strict';

// Windows only. node scripts/test-context-bar-integration.cjs [--asar <app.asar>] [--check-locales]
// TM_CONTEXT_EVIDENCE must point to a new directory. Never capture the desktop.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { setTimeout: wait } = require('node:timers/promises');
const electron = require('electron');

function launchIsolated() {
  const dir = path.resolve(__dirname, '../tmp');
  fs.mkdirSync(dir, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(dir, 'context-integration-'));
  try {
    const env = { HOME: scratch, USERPROFILE: scratch,
      CODEX_HOME: path.join(scratch, '.codex'), TOKSCALE_EXTRA_DIRS: '',
      APPDATA: path.join(scratch, 'roaming'), LOCALAPPDATA: path.join(scratch, 'local'),
      TMP: scratch, TEMP: scratch, TOKEN_MONITOR_CLIENTS: 'codex',
      TM_CONTEXT_EVIDENCE: process.env.TM_CONTEXT_EVIDENCE };
    for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'COMSPEC', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    for (const target of [env.CODEX_HOME, env.APPDATA, env.LOCALAPPDATA]) fs.mkdirSync(target);
    const result = spawnSync(electron, ['--user-data-dir=' + path.join(scratch, 'profile'), __filename,
      ...process.argv.slice(2)], { env, windowsHide: true, encoding: 'utf8', timeout: 120000 });
    // Chromium diagnostics may include absolute paths. Only relay our own status lines.
    for (const line of result.stdout?.split(/\r?\n/) || []) {
      if (/^TM (PASS|FAIL) [a-z0-9 ._-]+$/i.test(line)) console.log(line);
    }
    return result.status ?? 1;
  } finally {
    fs.rmSync(scratch, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 });
  }
}

if (!process.versions.electron) {
  try { process.exitCode = launchIsolated(); }
  catch (_) { console.error('TM FAIL isolated launcher'); process.exitCode = 1; }
} else start();

function option(flag) {
  const index = process.argv.indexOf(flag);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  assert.ok(value && !value.startsWith('--'));
  return path.resolve(value);
}

function start() {
  const { app, protocol } = electron;
  let stage = 'startup';
  const step = name => { stage = name; };
  function fail(error) {
    const line = error?.stack?.match(/test-context-bar-integration\.cjs:(\d+)/)?.[1] || 'unknown';
    console.log('TM FAIL ' + stage + ' line ' + line + ' ' + (error?.name || 'timeout'));
    app.exit(1);
  }
  process.on('uncaughtException', fail);
  process.on('unhandledRejection', fail);
  setTimeout(fail, 100000);
  assert.equal(process.platform, 'win32');
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), path.join(process.env.HOME, 'profile'));
  assert.equal(app.getPath('userData'), path.join(process.env.HOME, 'profile'));
  assert.equal(process.env.CODEX_HOME, path.join(process.env.HOME, '.codex'));
  assert.equal(fs.readdirSync(process.env.CODEX_HOME).length, 0);
  assert.ok(!process.env.TOKSCALE_EXTRA_DIRS);
  assert.ok(process.env.TM_CONTEXT_EVIDENCE);
  const evidence = path.resolve(process.env.TM_CONTEXT_EVIDENCE);
  fs.mkdirSync(path.dirname(evidence), { recursive: true });
  fs.mkdirSync(evidence);
  const archive = option('--asar');
  const root = archive || path.resolve(__dirname, '..');
  const src = path.join(root, 'src/electron');
  const load = name => require(path.join(src, name));
  const encoding = createRequire(path.join(src, 'contextBar/tokenizer.js')).resolve('gpt-tokenizer/encoding/o200k_base');
  if (archive) assert.ok(encoding.startsWith(root + path.sep));
  const resources = archive ? path.dirname(root) : path.join(root, 'build');
  const helper = path.join(resources, 'windows-context', 'TokenMonitor.Context.exe');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-background-networking');
  load('plugins/runtime').registerPluginScheme(protocol);
  app.whenReady().then(() => run({ step, src, load, helper, evidence })).then(() => {
    assert.equal(require.cache[encoding], undefined);
    console.log('TM PASS ' + (archive ? 'archive' : 'source') + ' electron ' + process.versions.electron);
    app.exit(0);
  }, fail);
}

function checkHelper(file) {
  const sample = spawnSync(file, ['--once'], { windowsHide: true, timeout: 8000, encoding: 'utf8' });
  assert.equal(sample.status, 0);
  const frame = JSON.parse(sample.stdout);
  assert.equal(typeof frame.visible, 'boolean');
  if (frame.visible) assert.ok(frame.rect.width > 0 && frame.rect.height > 0);
  console.log('TM PASS locator once');
}

function row(type, payload, at = Date.now()) {
  return JSON.stringify({ type, timestamp: new Date(at).toISOString(), payload }) + '\n';
}

function message(role, text) {
  return { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] };
}

function fixture() {
  const root = process.env.CODEX_HOME;
  const dir = path.join(root, 'sessions', '2026', '12', '12');
  fs.mkdirSync(dir, { recursive: true });
  const digest = text => createHash('sha256').update(text).digest('hex');
  function add(n, project, text, title = 'Sample session') {
    const id = '00000000-0000-4000-8000-00000000000' + n;
    const sessionId = 'rollout-2026-12-12T00-00-00-' + id;
    const file = path.join(dir, sessionId + '.jsonl');
    fs.appendFileSync(path.join(root, 'session_index.jsonl'), JSON.stringify({ id, thread_name: title }) + '\n');
    const end = Date.now();
    const usage = { input_tokens: 100, cached_input_tokens: 60, output_tokens: 20, total_tokens: 120 };
    fs.writeFileSync(file, row('session_meta', { id, session_id: id, history_mode: 'paginated', cwd: 'C:\\' + project }, end - 600)
      + row('event_msg', { type: 'user_message', message: text }, end - 500)
      + row('response_item', message('user', text), end - 500)
      + row('response_item', message('assistant', '你好'), end - 50)
      + row('response_item', message('system', 'Hello world'), end - 30)
      + row('response_item', { type: 'function_call', name: 'fn', arguments: '{}' }, end - 10)
      + row('token_usage_record', { usage }, end)
      + row('response_item', { type: 'function_call_output', output: 'const a = 1;' })
      + row('event_msg', { type: 'token_count', info: {
        last_token_usage: usage, model_context_window: 500
      } }));
    return { file, id, sessionId, suffix: id.slice(-8), binding: { titleHash: digest(title), projectHash: digest(project) } };
  }
  return { first: add(1, 'Demo', 'Hello world'), second: add(2, 'Another', '你好', 'Second sample'), add };
}

function foreground() {
  let current = null;
  let following = false;
  let frame = { visible: false };
  const pulse = () => current?.stdout.write(JSON.stringify(frame) + '\n');
  function launch(_exe, follow) {
    following = follow;
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, signalCode: null
    });
    current = child;
    const timer = setInterval(pulse, 500);
    child.stdin.once('finish', () => {
      clearInterval(timer);
      if (current === child) current = null;
      child.emit('exit', 0);
    });
    return child;
  }
  return { launch, active: () => current !== null, following: () => following, send(next) { frame = next; pulse(); } };
}

async function until(check) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await wait(50);
  }
  throw Error('integration timeout');
}

function businessWindow(src, width, height) {
  const win = new electron.BrowserWindow({
    width, height, useContentSize: true, show: false, frame: false, focusable: false,
    skipTaskbar: true, opacity: 0, webPreferences: {
      preload: path.join(src, 'preload.js'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false
    }
  });
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  return win;
}

function offlineServices(load) {
  const { ipcMain, session } = electron;
  const { contentSecurityPolicyForRequest } = load('contentSecurityPolicy');
  session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: /^(https?|wss?):/.test(details.url) }));
  session.defaultSession.webRequest.onHeadersReceived((details, done) => done({ responseHeaders: {
    ...details.responseHeaders, 'Content-Security-Policy': [contentSecurityPolicyForRequest(details)]
  } }));
  ipcMain.handle('app:getInfo', () => ({ platform: 'win32', version: '0.0.0' }));
  ipcMain.handle('appearance:getNativeMaterial', () => ({ colorScheme: 'light' }));
  ipcMain.handle('cursor:status', () => ({ accounts: [] }));
  for (const channel of ['stream:status', 'stats:get', 'dashboard:getHistory', 'tray:setIcons',
    'hub:getInfo', 'hub:getBuildStatus', 'app:repositoryStars', 'syncContent:status', 'serviceStatus:get',
    'appUpdate:getState', 'tokscale:getStatus', 'appearance:getBackgroundImage', 'codexResetForecast:get']) {
    ipcMain.handle(channel, () => null);
  }
  for (const channel of ['usage:clientSources', 'usage:untrackedClientsWithData', 'limits:accountSlots:list']) {
    ipcMain.handle(channel, () => []);
  }
}

function createHost({ load, src, main, dashboard, signal, cursor }) {
  const { ipcMain, nativeTheme, screen, BrowserWindow } = electron;
  const { normalizeContextBar, createContextBarHost, canLockLocalSession, fromWindow } = load('contextBar/host');
  const { readSessionDetailForPlatform } = load('../shared/sessionDetailResolver');
  const source = { generation: 1, deviceId: 'pc', hubMode: 'local', mode: 'local' };
  let settings = { deviceId: 'pc', hubMode: 'local', clients: 'codex', locale: 'zh-CN', language: 'zh-CN',
    customScanPaths: {}, codexContextBar: normalizeContextBar(), sessionTitlesEnabled: true, hubSyncSessionTitles: false,
    pluginsEnabled: false, pluginStates: {}, dashboardStageView: '2d', refreshMs: 60000, showTrayIcon: false,
    reduceMotion: 'always', glassOpacity: 100, themeColors: {}, currency: 'USD', periodTabOrder: [] };
  const overlay = load('contextBar/overlay').createContextBarOverlay({
    electron: {
      nativeTheme,
      screen: {
        getCursorScreenPoint: () => cursor,
        screenToDipRect: screen.screenToDipRect.bind(screen), dipToScreenRect: screen.dipToScreenRect.bind(screen),
        getDisplayMatching: screen.getDisplayMatching.bind(screen), on: screen.on.bind(screen),
        removeListener: screen.removeListener.bind(screen)
      },
      BrowserWindow: function (options) {
        const win = new BrowserWindow(options);
        win.requestedTopmost = options.alwaysOnTop;
        win.setOpacity(0);
        return win;
      }
    },
    logger: () => { throw Error('overlay failed'); }
  });
  let state;
  const controller = load('contextBar/controller').createContextBarController({
    electron, launch: signal.launch, onState(next) { state = next; overlay.show(next); }
  });
  const host = createContextBarHost({
    controller, overlay, main: () => main, dashboard: () => dashboard,
    isLocal: request => canLockLocalSession(request, source)
  });
  let accountGeneration = 1;
  function configure(next = accountGeneration) {
    accountGeneration = next;
    host.configure({ settings, generation: source.generation, accountGeneration, language: settings.locale, theme: 'light' });
  }
  configure();
  function persist(patch) {
    settings = { ...settings, ...patch };
    configure();
    for (const win of [main, dashboard]) win.webContents.send('settings:push', settings);
    return settings;
  }
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:update', (event, patch) => {
    assert.ok(fromWindow(event, main));
    assert.deepEqual(Object.keys(patch), ['codexContextBar']);
    return persist({ codexContextBar: normalizeContextBar(patch.codexContextBar) });
  });
  ipcMain.handle('context-bar:status', host.status);
  ipcMain.handle('context-bar:set', host.set);
  ipcMain.on('context-bar:forget', host.forget);
  ipcMain.handle('session:getDetail', (event, { client, sessionId, period, snapshotSource }) => {
    if (snapshotSource != null && snapshotSource !== source.generation) {
      host.forget(event);
      return null;
    }
    return host.readDetail(event, { client, sessionId, snapshotSource }, verify =>
      readSessionDetailForPlatform({ client, sessionId, period, customScanPaths: settings.customScanPaths },
        verify ? { workerPath: path.join(src, 'contextBar/detailWorker.js') } : {}));
  });
  return { host, configure, persist, getSettings: () => settings, state: () => state };
}

function createRuntime({ load, main, dashboard, persist, getSettings }) {
  const { app, BrowserWindow, ipcMain, session } = electron;
  return load('plugins/runtime').createPluginRuntime({
    electron: {
      app, BrowserWindow, ipcMain,
      session: {
        defaultSession: session.defaultSession,
        fromPartition: () => ({ fetch: async () => Response.json({ format: 1, title: 'Offline fixture', plugins: [] }) })
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
    },
    userDataDir: app.getPath('userData'), env: {}, getSettings, getContext: () => ({}), getLocale: () => getSettings().locale,
    persistPluginStates: pluginStates => persist({ pluginStates }), persistManagementSettings: persist,
    applySettingsPatch: persist, isMainSender: event => event.sender === main.webContents,
    isDashboardSender: event => event.sender === dashboard.webContents
  });
}

async function capture(win, selector, evidence, name) {
  await wait(150);
  const rect = await win.webContents.executeJavaScript(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
    const r = node.getBoundingClientRect();
    if (r.top < -1 || r.left < -1 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1) return null;
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.floor(r.width), height: Math.floor(r.height) };
  })()`);
  assert.ok(rect && rect.width && rect.height);
  assert.ok(!win.isFocused() && !win.isFocusable() && win.isVisible());
  const image = await win.webContents.capturePage(rect);
  assert.ok(!image.isEmpty());
  fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG());
}

async function run({ step, src, load, helper, evidence }) {
  const { app, ipcMain, screen } = electron;
  step('locator');
  checkHelper(helper);
  const sessions = fixture();
  const signal = foreground();
  const cursor = { x: 0, y: 0 };
  step('windows');
  offlineServices(load);
  app.on('browser-window-created', (_, win) => {
    win.on('focus', () => { throw Error('unexpected activation'); });
    win.webContents.on('console-message', details => {
      if (details.level === 'error') throw Error('renderer failure');
    });
  });
  const main = businessWindow(src, 470, 800);
  const dashboard = businessWindow(src, 1100, 850);
  const controls = createHost({ load, src, main, dashboard, signal, cursor });
  const runtime = createRuntime({ load, main, dashboard, ...controls });
  const ui = source => main.webContents.executeJavaScript(source);
  const dash = source => dashboard.webContents.executeJavaScript(source);
  const click = (exec, selector) => until(() => exec(`(() => {
    const node = document.querySelector('${selector}');
    if (!node || node.disabled) return false;
    node.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    node.click();
    return true;
  })()`));
  const ready = new Promise(resolve => ipcMain.once('dashboard:ready', resolve));
  const { host, state } = controls;
  const { first } = sessions;
  const area = screen.getPrimaryDisplay().workArea;
  const frame = {
    visible: true, windowId: '123:99', dpi: Math.round(screen.getPrimaryDisplay().scaleFactor * 96),
    rect: screen.dipToScreenRect(null, area),
    anchor: screen.dipToScreenRect(null, { x: area.x + area.width - 410, y: area.y + area.height - 60, width: 370, height: 30 }),
    binding: first.binding
  };
  async function open(enabled, name, canLock = enabled) {
    step(name);
    await dash('closeDrawer()');
    await dash(`openDrawer({ kind: 'session', session: {
      sessionId: '${first.sessionId}', client: 'codex', title: 'Synthetic session', isNativeLocal: true, totalTokens: 120,
      context: ${name.startsWith('03-') ? '{ percentUsed: 24 }' : 'null'}
    } })`);
    await until(() => dash(`!!els.drawerBody.querySelector('.dash-drawer-composition') &&
      !!els.drawerBody.querySelector('#codexContextBarLock') === ${canLock}`));
    const status = await dash('tokenMonitor.contextBar.status()');
    assert.equal(status.enabled, enabled);
    assert.equal(Number.isInteger(status.ticket), canLock);
    assert.equal(signal.active(), enabled);
    if (!enabled) {
      assert.equal(await dash('tokenMonitor.contextBar.set(1,true)'), false);
      assert.ok(!state()?.visible);
    }
    await capture(dashboard, '.dash-drawer', evidence, name);
    console.log('TM PASS ' + name);
    return status.ticket;
  }
  try {
    step('runtime');
    await runtime.start();
    await main.loadFile(path.join(src, 'renderer/index.html'));
    await dashboard.loadFile(path.join(src, 'renderer/dashboard/dashboard.html'));
    await ready;
    step('settings');
    await until(() => ui('Boolean(state.settings && initialSettingsApplied)'));
    await click(ui, '#settingsButton');
    await click(ui, '[data-settings-section="tools"]');
    await until(() => ui('!!document.querySelector("#toolHealthDisclosure-codex")'));
    await click(ui, '#toolHealthDisclosure-codex');
    await until(() => ui('!!document.querySelector("#codexContextBarEnabled")'));
    await ui('document.querySelector(".codex-context-bar-settings").scrollIntoView({block:"center"})');
    await wait(350);
    assert.equal(await ui('document.querySelector("#codexContextBarEnabled").checked'), false);
    await capture(main, '.codex-context-bar-settings', evidence, 'settings-off');
    const offHeight = await ui("document.querySelector('.codex-context-bar-settings').offsetHeight");
    assert.ok(await ui("!document.querySelector('#codexContextBarNote, #codexContextBarDisclosure, #codexContextBarDetails')"));
    await open(false, '01-disabled');
    if (process.argv.includes('--check-locales')) {
      step('redacted group language switch');
      await dash(`openDrawer({ kind: 'session', session: {
        title: 'Fixture title', projectLabel: 'Project', sessionGroup: true, subagentGroup: true,
        groupRows: [{ title: 'Fixture member', projectLabel: 'Project', groupRole: 'main', totalTokens: 7 }]
      } })`);
      const groupText = () => dash("els.drawerTitle.textContent + ' ' + els.drawerBody.innerText");
      await until(async () => (await groupText()).includes('Fixture member'));
      controls.persist({ sessionTitlesEnabled: false });
      await until(async () => !(await groupText()).includes('Fixture'));
      controls.persist({ locale: 'ja', language: 'ja' });
      await until(() => dash("state.locale === 'ja'"));
      assert.ok(!(await groupText()).includes('Fixture'));
      controls.persist({ sessionTitlesEnabled: true });
      await until(async () => (await groupText()).includes('Fixture member'));
      assert.ok((await groupText()).includes('Fixture title'));
      controls.persist({ locale: 'zh-CN', language: 'zh-CN' });
      await until(() => dash("state.locale === 'zh-CN'"));
      step('simultaneous locale and units');
      await dash(`openDrawer({ kind: 'session', session: { client: 'codex', title: 'Units', totalTokens: 123000,
        sessionId: 'fixture', sourceDevice: { deviceId: 'other' } } })`);
      controls.persist({ locale: 'zh-TW', language: 'zh-TW', compactTokenUnits: 'localized' });
      await until(() => dash("state.locale === 'zh-TW'"));
      assert.ok(await dash("els.drawerBody.querySelector('.dash-usage-cell strong').textContent.includes('萬')"));
      controls.persist({ locale: 'zh-CN', language: 'zh-CN', compactTokenUnits: 'western' });
      await until(() => dash("state.locale === 'zh-CN'"));
      assert.ok(await dash("els.drawerBody.querySelector('.dash-usage-cell strong').textContent.includes('K')"));
      console.log('TM PASS hidden group titles stay hidden then restore across locales');
    }
    step('enable bar');
    await click(ui, '#codexContextBarEnabled');
    await until(signal.active);
    step('fold context settings');
    const disclosure = '#codexContextBarDisclosure';
    const barPrefs = controls.getSettings().codexContextBar;
    const panel = '.codex-context-bar-settings';
    const panelHeight = () => ui("document.querySelector('.codex-context-bar-settings').offsetHeight");
    await until(() => ui("document.querySelector('#codexContextBarDisclosure')?.ariaExpanded === 'true'"));
    await ui("document.querySelector('.codex-context-bar-settings').scrollIntoView({block:'center',behavior:'instant'})");
    const expandedHeight = await panelHeight();
    await capture(main, panel, evidence, 'settings-expanded');
    assert.ok(await ui(`(() => {
      const button = document.querySelector('#codexContextBarDisclosure');
      const r = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`));
    await click(ui, disclosure);
    await until(() => ui("document.querySelector('#codexContextBarDisclosure')?.ariaExpanded === 'false'"));
    controls.persist({ language: 'zh-CN' });
    await wait(200);
    assert.ok(await ui("document.querySelector('#codexContextBarEnabled').checked && !document.querySelector('#codexContextBarShowSpeed') && !document.querySelector('#codexContextBarNote')"));
    assert.equal(await panelHeight(), offHeight);
    assert.ok(expandedHeight > offHeight);
    assert.deepEqual(controls.getSettings().codexContextBar, barPrefs);
    assert.ok(signal.active());
    await capture(main, panel, evidence, 'settings-folded');
    await click(ui, disclosure);
    await until(() => ui("!!document.querySelector('#codexContextBarShowSpeed')"));
    for (const locale of ['en', 'es', 'pt-BR', 'ja', 'ko', 'zh-TW', 'zh-CN']) {
      step('metric layout ' + locale);
      controls.persist({ locale, language: locale });
      await until(() => ui("currentLocale() === '" + locale + "'"));
      await wait(100);
      const result = await ui(`(() => {
        const inputs = [...document.querySelectorAll('.context-bar-readouts input')];
        const positions = inputs.map(input => input.getBoundingClientRect());
        const line = document.querySelector('.context-bar-readouts');
        return {
          names: inputs.map(input => input.parentElement.innerText.trim()),
          oneRow: positions.length === 3 && positions.every(r => r.width && Math.abs(r.top - positions[0].top) < 1),
          fits: line.scrollWidth <= line.clientWidth + 1,
          labels: inputs.every((input, index) => {
            const key = 'settings.tools.contextBar' + ['Speed', 'Cache', 'Usage'][index];
            return !input.hasAttribute('title') && input.parentElement.getAttribute('data-context-hint') === t(key)
              && input.getAttribute('aria-label') === t(key)
              && input.parentElement.innerText.trim() === t(key + 'Short');
          })
        };
      })()`);
      assert.ok(result.oneRow && result.fits && result.labels, JSON.stringify(result));
      if (locale === 'zh-CN') assert.deepEqual(result.names, ['速率（token/s）', '缓存命中率', '上下文占用率']);
    }
    console.log('TM PASS folded settings keep the bar running and all seven locales fit three readouts in one row');
    if (process.argv.includes('--settings-only')) return;
    step('experimental toggle');
    const follow = '#codexContextBarFollowWindow';
    await until(() => ui(`!!document.querySelector('${follow}')`));
    assert.equal(await ui(`document.querySelector('${follow}').checked`), false);
    await click(ui, follow);
    await until(() => signal.following() && controls.getSettings().codexContextBar.followWindow);
    await ui('document.querySelector(".codex-context-bar-settings").scrollIntoView({block:"center",behavior:"instant"})');
    await wait(300);
    await capture(main, '.codex-context-bar-settings', evidence, 'follow-mode');
    await click(ui, follow);
    await until(() => !signal.following() && !controls.getSettings().codexContextBar.followWindow);
    console.log('TM PASS experimental setting starts and stops without restart');
    signal.send(frame);
    await until(() => state()?.status && state().status !== 'loading');
    step('analysis ' + state().status);
    assert.equal(state().status, 'estimated');
    assert.equal(state().analysis.total, 12);
    const oldTicket = await open(true, '03-enabled');
    if (process.argv.includes('--check-locales')) {
      step('locale setup');
      const strip = electron.BrowserWindow.getAllWindows().find(w => host.owns(w) && w.isVisible());
      const { x, y } = strip.getBounds();
      Object.assign(cursor, { x: x + strip.getBounds().width - 24, y: y + 10 });
      const detail = () => electron.BrowserWindow.getAllWindows().find(w => host.owns(w) && w !== strip && w.isVisible());
      await until(() => !!detail());
      const card = detail();
      for (const [locale, cache, label] of [
        ['zh-TW', '命中', '工具輸出'],
        ['ja', 'ヒット', 'ツール出力'],
        ['ko', '적중', '도구 출력'],
        ['pt-BR', 'Acerto', 'Saída de ferramentas'],
        ['es', 'Acierto', 'Salida de herramientas'],
        ['en', 'Hit', 'Tool output'],
        ['zh-CN', '命中', '工具输出']
      ]) {
        step('locale ' + locale + ' overlay');
        controls.persist({ language: locale, locale });
        const translated = (w, word) => w.webContents.executeJavaScript(
          `document.documentElement.lang === '${locale}' && document.body.innerText.includes('${word}')`);
        await until(() => translated(strip, cache));
        await until(() => translated(card, label));
        assert.equal(state().analysis.total, 12);
        step('locale ' + locale + ' session');
        assert.ok(await dash(`document.querySelector('#codexContextBarLock')?.textContent === t('dashboard.sessions.contextBarLock')
          && document.querySelector('.dash-usage-summary #codexContextBarLock') && document.querySelector('.dash-usage-meta')?.textContent.includes(t('dashboard.sessions.context'))
          && document.querySelector('.dash-drawer-section-title')?.textContent === t('dashboard.anatomy.title')`));
        assert.equal((await dash('tokenMonitor.contextBar.status()')).ticket, oldTicket);
        if (['ja', 'es', 'zh-CN'].includes(locale)) {
          await capture(dashboard, '.dash-drawer', evidence, 'locale-' + locale + '-drawer');
          await capture(card, '.card', evidence, 'locale-' + locale + '-card');
        }
      }
      Object.assign(cursor, { x: area.x, y: area.y });
      await until(() => card.isDestroyed());
      console.log('TM PASS live locale changes in strip and session details');
    }
    const ticket = await open(true, '04-bar-only');
    assert.notEqual(oldTicket, ticket);
    assert.equal(await dash(`tokenMonitor.contextBar.set(${oldTicket},true)`), false);
    assert.equal(await ui(`tokenMonitor.contextBar.set(${ticket},true)`), false);

    const owned = () => electron.BrowserWindow.getAllWindows().filter(host.owns);
    const off = () => !state()?.visible && owned().length === 0;
    const status = () => ui('tokenMonitor.contextBar.status()');
    async function expect(mode, kind, total) {
      await until(() => state()?.visible && state().mode === mode && state().status === kind);
      const data = state();
      assert.equal(data.analysis?.total ?? null, total);
      assert.equal(data.lockSuffix, mode === 'locked' ? first.suffix : null);
      assert.ok(!JSON.stringify(data).includes('Hello world'));
      assert.ok(!JSON.stringify(data).includes(first.sessionId));
    }
    async function surface(card, content) {
      const win = () => owned().find(w => w.isVisible() && (w.getBounds().height > 100) === card);
      await until(() => !!win());
      const target = win();
      const read = expression => target.webContents.executeJavaScript(expression);
      await until(() => read(`document.body.innerText.includes(${JSON.stringify(content)})`));
      assert.ok(await read("typeof require === 'undefined' && typeof tokenMonitor === 'undefined' && Object.keys(contextBar).join() === 'onDisplay'"));
      if (!target.isAlwaysOnTop()) {
        step('topmost ' + (card ? 'card' : 'strip') + ' requested ' + target.requestedTopmost +
          ' following ' + signal.following() + ' configured ' + controls.getSettings().codexContextBar.followWindow);
        await until(() => target.isAlwaysOnTop());
      }
      assert.ok(target.isAlwaysOnTop());
      return target;
    }
    async function hover(name, text, percentages, cardText = text) {
      const strip = await surface(false, text);
      await capture(strip, '.strip', evidence, name + '-strip');
      const { x, y, width } = strip.getBounds();
      Object.assign(cursor, { x: x + width - 24, y: y + 10 });
      const card = await surface(true, cardText);
      await capture(card, '.card', evidence, name + '-card');
      const values = await card.webContents.executeJavaScript(`({
        text: document.body.innerText,
        shares: [...document.querySelectorAll('.percent')].map(n => n.textContent),
        segments: [...document.querySelectorAll('.track > span')].map(n => Number(n.style.flexGrow))
      })`);
      assert.deepEqual(values.shares, percentages);
      if (!percentages.length) assert.ok(!values.text.includes('%') && !values.segments.length);
      Object.assign(cursor, { x: area.x, y: area.y });
      await until(() => card.isDestroyed());
      assert.equal(owned().length, 1);
      return values;
    }
    const lock = () => click(dash, '#codexContextBarLock');
    async function settingsShot(name) {
      step(name);
      await ui('document.querySelector(".codex-context-bar-settings").scrollIntoView({block:"center",behavior:"instant"})');
      await wait(300);
      await capture(main, '.codex-context-bar-settings', evidence, name);
    }
    step('automatic shares');
    await expect('auto', 'estimated', 12);
    assert.deepEqual(state().analysis.counts, { toolOutput: 6, user: 2, assistant: 1, toolCall: 1, instructions: 2 });
    const shares = ['1.2%', '0.4%', '0.2%', '0.2%', '0.4%', '21.6%', '76.0%'];
    const auto = await hover('05-auto', '24.0%', shares);
    assert.deepEqual(auto.segments, [6, 2, 1, 1, 2, 108, 380]);
    step('readout settings');
    const settingsStrip = await surface(false, '24.0%');
    const metricIds = ['ShowSpeed', 'ShowCache', 'ShowUsage'];
    const metricOrder = ['rate', 'cache', 'used'];
    const visibleMetrics = () => settingsStrip.webContents.executeJavaScript(
      "[...document.querySelectorAll('.readouts > span')].filter(n => n.checkVisibility()).map(n => n.className).join()");
    await settingsShot('05-readout-settings');
      step('usage warning');
      const threshold = '#codexContextBarUsageThreshold';
      const warningToggle = '#codexContextBarShowUsageWarning';
      const warningOn = () => settingsStrip.webContents.executeJavaScript(`(() => {
        const color = selector => getComputedStyle(document.querySelector(selector)).color;
        return color('.used .usage-value') !== color('.used') && color('.used .metric-label') === color('.used');
      })()`);
      const setThreshold = value => ui(`(() => {
        const input = document.querySelector('${threshold}');
        input.value = '${value}';
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return input.value;
      })()`);
      assert.equal(await ui(`document.querySelector('${threshold}').value`), '85');
      assert.equal(await warningOn(), false);
      for (const invalid of ['', '0', '101', '23.9']) assert.equal(await setThreshold(invalid), '85');
      await setThreshold(24);
      await until(warningOn);
      await capture(settingsStrip, '.strip', evidence, '05-threshold');
      await click(ui, warningToggle);
      await until(async () => !await warningOn() && await ui(`document.querySelector('${threshold}').disabled`));
      assert.equal(controls.getSettings().codexContextBar.usageThreshold, 24);
      await click(ui, warningToggle);
      await until(async () => await warningOn() && await ui(`!document.querySelector('${threshold}').disabled`));
      await setThreshold(85);
      await until(async () => !await warningOn() && await ui(`!document.querySelector('${threshold}').disabled`));
      console.log('TM PASS usage warning input and toggle');
    let prior = 7;
    for (const mask of [7, 5, 4, 0, 1, 3, 2, 6, 7]) {
      step('readouts ' + mask);
      for (const [i, id] of metricIds.entries()) {
        const selector = '#codexContextBar' + id;
        if ((mask ^ prior) & (1 << i)) await click(ui, selector);
        const key = id[0].toLowerCase() + id.slice(1);
        const expected = !!(mask & (1 << i));
        await until(() => controls.getSettings().codexContextBar[key] === expected);
        await until(() => ui(`(() => {
          const input = document.querySelector('${selector}');
          return input && !input.disabled && input.checked === ${expected};
        })()`));
      }
      prior = mask;
      const order = metricOrder.filter((_, i) => mask & (1 << i));
      await until(async () => await visibleMetrics() === order.join());
      if (mask === 5) await capture(settingsStrip, '.strip', evidence, '05-skip-cache');
      if (mask === 0) {
        assert.ok(await settingsStrip.webContents.executeJavaScript(`(() => {
          const r = document.querySelector('.strip').getBoundingClientRect();
          return Math.abs(r.width - 160) <= 1 && Math.abs(r.right - innerWidth) <= 1;
        })()`));
        const only = await hover('05-right', '', shares, '24.0%');
        assert.deepEqual(only.segments, auto.segments);
        assert.ok(only.text.includes('tok/s') && only.text.includes('60.0%'));
      }
    }
    console.log('TM PASS all eight readout combinations with right aligned track and intact hover');
    for (const [width, expected] of [[270, 'cache,used'], [180, 'used'], [270, 'cache,used']]) {
      step('metric priority ' + width);
      const anchor = screen.dipToScreenRect(null, {
        x: area.x + area.width - width - 40, y: area.y + area.height - 60, width, height: 30
      });
      signal.send({ ...frame, anchor });
      await until(async () => await visibleMetrics() === expected);
      await capture(settingsStrip, '.strip', evidence, '05-priority-' + width);
    }
    signal.send(frame);
    await until(async () => await visibleMetrics() === metricOrder.join());
    console.log('TM PASS usage retained before cache and speed on resize');
    async function compactCheck(name, locked) {
      step(name + ' start');
      const strip = await surface(false, locked ? first.suffix : '24.0%');
      const narrow = screen.dipToScreenRect(null, {
        x: area.x + area.width - 152, y: area.y + area.height - 60, width: 112, height: 30
      });
      signal.send({ ...frame, anchor: narrow });
      step(name + ' no labels');
      await until(() => strip.webContents.executeJavaScript(
        "!!document.querySelector('.strip .track') && document.body.innerText.trim() === ''"));
      assert.equal(await strip.webContents.executeJavaScript(
        "!!document.querySelector('.lock-mark')?.checkVisibility()"), locked);
      const bounds = await strip.webContents.executeJavaScript(`(() => {
        const r = document.querySelector('.strip').getBoundingClientRect();
        return [r.width, r.right, innerWidth];
      })()`);
      step(name + ' width ' + bounds.join(' '));
      // Fractional DPI can report a nominal 113 DIP as 113.0000076.
      assert.ok(Math.round(bounds[0]) <= 113 && Math.abs(bounds[1] - bounds[2]) <= 1);
      step(name + ' hover');
      const compact = await hover(name, '', shares, locked ? first.suffix : '24.0%');
      assert.deepEqual(compact.segments, auto.segments);
      signal.send(frame);
      await until(() => strip.webContents.executeJavaScript(
        "['tok/s', '60.0%', '24.0%'].every(text => document.body.innerText.includes(text))"));
    }
    await compactCheck('05-compact', false);
    assert.ok(auto.text.includes('120 / 500') && auto.text.includes('40.0 tok/s') && auto.text.includes('60.0%'));
    console.log('TM PASS window shares, residual, free space, output speed and cache hit');

    step('collapsed sidebar and header-only duplicate');
    const unique = sessions.add(4, 'Demo', 'Hello world', 'Unique header');
    const collapsed = {
      ...frame,
      rect: screen.dipToScreenRect(null, { x: area.x, y: area.y, width: 480, height: 680 }),
      anchor: screen.dipToScreenRect(null, { x: area.x + 90, y: area.y + 620, width: 125, height: 28 }),
      binding: { titleHash: unique.binding.titleHash, headerVerified: true }
    };
    signal.send({ ...frame, binding: unique.binding });
    await expect('auto', 'estimated', 12);
    signal.send(collapsed);
    await expect('auto', 'estimated', 12);
    const narrowHeader = await hover('05-no-sidebar', '', shares, '24.0%');
    assert.deepEqual(narrowHeader.segments, auto.segments);
    sessions.add(6, 'Another', 'Hello world', 'Unique header');
    signal.send({ ...collapsed, binding: { titleHash: unique.binding.titleHash, headerVerified: true } });
    await expect('auto', 'unbound', null);
    await surface(false, '同名');
    signal.send(frame);
    await expect('auto', 'estimated', 12);
    console.log('TM PASS hidden sidebar follows verified unique title and rejects ambiguous titles');

    step('temporary group and membership removal');
    const scratch = sessions.add(5, 'Documents\\Codex\\2026-12-12\\scratch', '你好', 'Temporary chat');
    const group = createHash('sha256').update('临时会话').digest('hex');
    const stateFile = path.join(process.env.CODEX_HOME, '.codex-global-state.json');
    fs.writeFileSync(stateFile, JSON.stringify({ 'projectless-thread-ids': [scratch.id] }));
    signal.send({ ...frame, binding: { titleHash: scratch.binding.titleHash, projectHash: group } });
    await expect('auto', 'estimated', 11);
    assert.equal(state().analysis.counts.user, 1);
    await hover('05-temporary', '24.0%', ['1.2%', '0.2%', '0.2%', '0.2%', '0.4%', '21.8%', '76.0%']);
    fs.writeFileSync(stateFile, JSON.stringify({ 'projectless-thread-ids': [] }));
    await expect('auto', 'unbound', null);
    await surface(false, '未绑定');
    signal.send(frame);
    await expect('auto', 'estimated', 12);
    console.log('TM PASS temporary chat follows verified group membership and clears stale data');

    step('focus and selection');
    signal.send({ visible: false });
    assert.ok(off());
    signal.send({ ...frame, binding: null });
    await expect('auto', 'unbound', null);
    const help = await hover('06-new', '未绑定', []);
    assert.ok(help.text.includes('手动锁定'));
    const another = { ...frame, windowId: '123:100', binding: sessions.second.binding };
    signal.send(another);
    await expect('auto', 'estimated', 11);
    assert.equal(state().analysis.counts.user, 1);
    signal.send({ ...frame, anchor: null });
    assert.ok(off());
    sessions.add(3, 'Demo', 'Hello world');
    signal.send(frame);
    await expect('auto', 'unbound', null);
    await surface(false, '同名');
    console.log('TM PASS focus loss no anchor new thread duplicate title and project');

    step('manual lock');
    await lock();
    await expect('locked', 'estimated', 12);
    assert.deepEqual(await status(), { enabled: true, suffix: first.suffix });
    step('pinned page transition');
    const original = fs.readFileSync(first.file, 'utf8');
    const meter = n => row('event_msg', {type:'token_count',info:{
      last_token_usage:{input_tokens:n-10,output_tokens:10,total_tokens:n},model_context_window:500
    }});
    const priorPage = original + meter(350);
    const nextFile = first.file.replace(/\.jsonl$/, '_00000000-0000-4000-8000-000000000009.jsonl');
    fs.appendFileSync(first.file, priorPage.slice(original.length));
    await until(() => state().analysis?.context?.contextTokens === 350);
    await surface(false, '70.0%');
    fs.writeFileSync(nextFile, row('session_meta', { id:first.id,session_id:first.id,cwd:'C:\\Demo',history_mode:'paginated',
      history_base:{thread_id:first.id,end_byte_offset:Buffer.byteLength(priorPage),end_ordinal_exclusive:10}
    })+row('response_item',message('user','Hello world'))+meter(450));
    await until(() => state().mode === 'locked' && state().analysis?.context?.contextTokens === 450);
    assert.equal(state().analysis.total, 14);
    const pinnedStrip = await surface(false, '90.0%');
    assert.ok(await pinnedStrip.webContents.executeJavaScript("!!document.querySelector('.usage-value.usage-warning')"));
    await capture(pinnedStrip, '.strip', evidence, '07-pinned-new-page');
    fs.unlinkSync(nextFile);
    fs.writeFileSync(first.file, original);
    await until(() => state().analysis?.context?.contextTokens === 120);
    console.log('TM PASS verified dashboard lock follows 70 to 90 and restores');
    await until(() => dash(`document.querySelector('#codexContextBarLock')?.innerText.includes('${first.suffix}')`));
    await capture(dashboard, '.dash-drawer', evidence, '07-locked-dashboard');
    await until(() => ui(`document.querySelector('#codexContextBarUnlock')?.innerText.includes('${first.suffix}')`));
    await settingsShot('08-locked-settings');
    step('lock across focus and selection changes');
    await hover('09-locked', first.suffix, shares);
    await compactCheck('09-compact-locked', true);
    signal.send({ visible: false });
    assert.ok(off());
    assert.equal((await status()).suffix, first.suffix);
    signal.send(another);
    await expect('locked', 'estimated', 12);
    await lock();
    await expect('auto', 'estimated', 11);
    assert.equal((await status()).suffix, null);
    await lock();
    await expect('locked', 'estimated', 12);
    await dash('closeDrawer()');
    await until(async () => (await dash('tokenMonitor.contextBar.status()')).ticket === null);
    assert.equal(await dash(`tokenMonitor.contextBar.set(${ticket},false)`), false);
    assert.equal((await status()).suffix, first.suffix);

    step('manual position and main unlock');
    signal.send({ ...another, anchor: null });
    assert.ok(off());
    await click(ui, '#codexContextBarManual');
    await expect('locked', 'estimated', 12);
    await until(() => ui("!!document.querySelector('#codexContextBarOffsetX')"));
    await settingsShot('10-manual-settings');
    step('manual offset and settings unlock');
    const positioned = await surface(false, first.suffix);
    const before = positioned.getBounds().x;
    await ui(`(() => {
      const input = document.querySelector('#codexContextBarOffsetX');
      input.value = '-30';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(() => Math.abs(positioned.getBounds().x - before + 30) <= 1);
    assert.equal((await status()).suffix, first.suffix);
    await click(ui, '#codexContextBarUnlock');
    await expect('auto', 'estimated', 11);
    await click(ui, '#codexContextBarManual');
    await until(off);
    signal.send(another);
    await expect('auto', 'estimated', 11);
    console.log('TM PASS lock persistence stale ticket unlock manual placement and offset');

    step('append');
    fs.appendFileSync(sessions.second.file, row('response_item', message('user', 'Hello world'))
      + row('response_item', { type: 'reasoning', encrypted_content: 'excluded' }));
    await expect('auto', 'partial', 13);
    const partial = await hover('11-append', '24.0%', ['1.2%', '0.6%', '0.2%', '0.2%', '0.4%', '21.4%', '76.0%']);
    assert.ok(partial.text.includes('推理'));
    step('opaque compaction');
    fs.appendFileSync(sessions.second.file, row('compacted', { message: 'opaque' }));
    await expect('auto', 'unavailable', null);
    const compact = await hover('12-compaction', '未知', [], '压缩');
    assert.ok(compact.text.includes('压缩'));
    step('replacement history');
    fs.appendFileSync(sessions.second.file, row('compacted', { replacement_history: [message('assistant', '你好')] }));
    await expect('auto', 'estimated', 1);
    await hover('13-replacement', 'tok/s', Array(7).fill('—'), '容量未知');
    console.log('TM PASS append partial compaction and replacement history');

    step('lock missing');
    await open(true, '14-before-missing');
    await lock();
    await expect('locked', 'estimated', 12);
    const saved = fs.readFileSync(first.file);
    fs.unlinkSync(first.file);
    await expect('locked', 'lock-missing', null);
    await hover('15-missing', first.suffix, []);
    fs.writeFileSync(first.file, saved);
    await expect('locked', 'estimated', 12);
    step('account generation');
    controls.configure(2);
    await until(off);
    assert.deepEqual(await status(), { enabled: true, suffix: null });
    assert.equal((await dash('tokenMonitor.contextBar.status()')).ticket, null);
    await expect('auto', 'estimated', 1);
    step('duplicate local detail');
    const archiveDir = path.join(process.env.CODEX_HOME, 'archived_sessions');
    const duplicate = path.join(archiveDir, path.basename(first.file));
    fs.mkdirSync(archiveDir);
    fs.copyFileSync(first.file, duplicate);
    await open(true, '16-ambiguous-detail', false);
    fs.unlinkSync(duplicate);
    await open(true, '17-before-disable');
    step('disable');
    await lock();
    await expect('locked', 'estimated', 12);
    await click(ui, '#codexContextBarEnabled');
    await until(() => !signal.active() && off());
    assert.deepEqual(await status(), { enabled: false, suffix: null });
    await until(() => ui("!document.querySelector('#codexContextBarDetails, #codexContextBarNote, #codexContextBarDisclosure')"));
    await until(() => dash("!document.querySelector('#codexContextBarLock')"));
    await capture(dashboard, '.dash-drawer', evidence, '18-disabled-after-lock');
    assert.equal(electron.BrowserWindow.getAllWindows().length, 2);
    console.log('TM PASS lock missing recovery account invalidation disable and release');
  } finally {
    host.dispose();
    await runtime.dispose();
    main.destroy();
    dashboard.destroy();
  }
}
