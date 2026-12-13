'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../src/electron/renderer/app.js'), 'utf8');
function functionsBetween(first, next) {
  return source.slice(source.indexOf(`function ${first}(`), source.indexOf(`function ${next}(`));
}

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
  }
  append(...nodes) { this.childNodes.push(...nodes); }
  getAttributeNames() { return [...this.attributes.keys()]; }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(event, listener) { this.listeners.set(event, listener); }
  set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get disabled() { return this.hasAttribute('disabled'); }
}
class Input extends Element {
  constructor() { super('input'); this.type = 'checkbox'; this.checked = false; }
}
function findInput(element, id) {
  if (element.id === id) return element;
  for (const child of element.childNodes) {
    const found = findInput(child, id);
    if (found) return found;
  }
  return null;
}

test('Windows Codex collection controls persist each position change and unlock without sending an identity', async () => {
  const saved = [];
  const released = [];
  const state = {
    appInfo: { platform: 'win32' },
    settings: { codexContextBar: { enabled: false, manual: false, offsetX: 0, offsetY: 0 } }
  };
  const context = vm.createContext({
    state, pendingSettingsPatches: new Set(), t: key => key, enabledClientSet: () => new Set(['codex']),
    document: { createElement: tag => tag === 'input' ? new Input() : new Element(tag) },
    window: { tokenMonitor: { contextBar: { set: (...args) => released.push(args) } } },
    saveSettings: async patch => { saved.push(patch); Object.assign(state.settings, patch); },
    refillOpenClientHealthPanel: () => {}
  });
  vm.runInContext(functionsBetween('codexDotsSettingState', 'localDayKey'), context);
  const render = () => context.clientHealthGroup({ id: 'collection', key: 'collection', state: 'local' }, [], 'codex');
  const input = id => findInput(render(), 'codexContextBar' + id);
  const enabled = input('Enabled');
  assert.equal(enabled.checked, false);
  assert.equal(input('Manual'), null);
  enabled.checked = true;
  await enabled.listeners.get('change')();
  const manual = input('Manual');
  manual.checked = true;
  await manual.listeners.get('change')();
  const offset = input('OffsetX');
  offset.valueAsNumber = -25;
  await offset.listeners.get('change')();
  assert.equal(saved.length, 3);
  assert.deepEqual({ ...saved[2].codexContextBar }, { enabled: true, manual: true, offsetX: -25, offsetY: 0 });
  const follow = input('FollowWindow');
  assert.equal(follow.checked, false);
  follow.checked = true;
  await follow.listeners.get('change')();
  assert.equal(input('FollowWindow').checked, true);
  for (const id of ['ShowSpeed', 'ShowCache', 'ShowUsage']) {
    const toggle = input(id);
    assert.equal(toggle.checked, true);
    toggle.checked = false;
    await toggle.listeners.get('change')();
    assert.equal(input(id).checked, false);
  }
  assert.deepEqual({ ...state.settings.codexContextBar }, {
    enabled: true, manual: true, followWindow: true, offsetX: -25, offsetY: 0, showSpeed: false, showCache: false, showUsage: false
  });
  state.contextBarSuffix = '12345678';
  await input('Unlock').listeners.get('click')();
  assert.deepEqual(released, [[null, false]]);
  state.appInfo.platform = 'darwin';
  assert.equal(input('Enabled'), null);
});

test('turning the bar off leaves one row and folding never writes the user settings', async () => {
  const saved = [];
  const prefs = {
    enabled: false, manual: true, offsetX: -25, showSpeed: false, showCache: true, showUsage: true,
    followWindow: true, usageThreshold: 82, compactionThreshold: 4
  };
  const state = { settings: { codexContextBar: prefs }, contextBarSuffix: '12345678' };
  let panel;
  const render = () => { panel = context.contextBarSettings(); };
  const context = vm.createContext({
    state, pendingSettingsPatches: new Set(), t: key => key, enabledClientSet: () => new Set(['codex']),
    document: { createElement: tag => tag === 'input' ? new Input() : new Element(tag) },
    async saveSettings(patch) { saved.push(patch); Object.assign(state.settings, patch); },
    refillOpenClientHealthPanel: render
  });
  vm.runInContext(functionsBetween('contextBarSettings', 'qoderCollectionControls'), context);
  const get = id => findInput(panel, 'codexContextBar' + id);
  const switchBar = async value => {
    const toggle = get('Enabled');
    toggle.checked = value;
    await toggle.listeners.get('change')();
  };
  render();
  assert.equal(panel.childNodes.length, 1);
  assert.equal(get('Note'), null);
  assert.equal(get('Disclosure'), null);
  await switchBar(true);
  assert.equal(get('Disclosure').getAttribute('aria-expanded'), 'true');
  assert.equal(get('Disclosure').getAttribute('aria-controls'), get('Details').id);
  const controls = ['ShowSpeed', 'ShowCache', 'ShowUsage', 'UsageThreshold', 'CompactionThreshold',
    'FollowWindow', 'Manual', 'OffsetX', 'OffsetY', 'Unlock', 'Note'];
  for (const id of controls) assert.ok(get(id), id);
  assert.equal(get('ShowSpeed').getAttribute('aria-label'), 'settings.tools.contextBarSpeed');
  get('Disclosure').listeners.get('click')();
  render();
  assert.equal(get('Enabled').checked, true);
  assert.equal(get('Disclosure').getAttribute('aria-expanded'), 'false');
  for (const id of controls) assert.equal(get(id), null, id);
  assert.equal(saved.length, 1);
  get('Disclosure').listeners.get('click')();
  assert.equal(get('ShowSpeed').checked, false);
  assert.equal(get('UsageThreshold').value, '82');
  assert.equal(get('CompactionThreshold').value, '4');
  assert.equal(get('OffsetX').value, '-25');
  assert.equal(saved.length, 1);
  get('Disclosure').listeners.get('click')();
  await switchBar(false);
  assert.equal(panel.childNodes.length, 1);
  assert.equal(get('Note'), null);
  assert.deepEqual({ ...state.settings.codexContextBar }, prefs);
  await switchBar(true);
  assert.equal(get('Disclosure').getAttribute('aria-expanded'), 'true');
  assert.equal(get('FollowWindow').checked, true);
});

test('usage reminder accepts only whole percentages and keeps the value while disabled', async () => {
  const state = { settings: { codexContextBar: { enabled: true, showUsageWarning: true, usageThreshold: 85 } } };
  const context = vm.createContext({
    state, pendingSettingsPatches: new Set(), t: key => key, enabledClientSet: () => new Set(['codex']),
    document: { createElement: tag => tag === 'input' ? new Input() : new Element(tag) },
    saveSettings: async patch => Object.assign(state.settings, patch),
    refillOpenClientHealthPanel() {}
  });
  vm.runInContext(functionsBetween('contextBarSettings', 'qoderCollectionControls'), context);
  const input = id => findInput(context.contextBarSettings(), 'codexContextBar' + id);
  const change = async (id, value) => {
    const field = input(id);
    if (typeof value === 'boolean') field.checked = value;
    else {
      field.value = String(value);
      field.valueAsNumber = value;
    }
    await field.listeners.get('change')();
    return field;
  };
  assert.ok(input('UsageThreshold'));
  for (const value of [1, 100, 89]) {
    await change('UsageThreshold', value);
    assert.equal(input('UsageThreshold').value, String(value));
  }
  for (const bad of [NaN, 0, 101, 88.5]) {
    assert.equal((await change('UsageThreshold', bad)).value, '89');
    assert.equal(state.settings.codexContextBar.usageThreshold, 89);
  }
  await change('ShowUsageWarning', false);
  assert.ok(input('UsageThreshold').disabled);
  await change('ShowUsageWarning', true);
  assert.equal(input('UsageThreshold').value, '89');
  assert.equal(input('UsageThreshold').disabled, false);
  await change('ShowUsage', false);
  assert.equal(input('ShowUsageWarning'), null);
  assert.equal(input('CompactionThreshold').value,'3');
  await change('CompactionThreshold',125);
  for (const bad of [0,NaN,1.5,1000]) {
    assert.equal((await change('CompactionThreshold',bad)).value,'125');
  }
  await change('ShowCompactionWarning',false);
  assert.ok(input('CompactionThreshold').disabled);
  await change('ShowCompactionWarning',true);
  assert.equal(input('CompactionThreshold').value,'125');
  assert.equal(input('CompactionThreshold').disabled,false);
  await change('ShowUsage', true);
  assert.equal(input('UsageThreshold').value, '89');
});

test('a pending metric write disables the whole group and restores saved values on failure', async () => {
  const state = { settings: { codexContextBar: { enabled: true, showSpeed: true } } };
  const pendingSettingsPatches = new Set();
  let panel, reject;
  const context = vm.createContext({
    state, pendingSettingsPatches, t: key => key, enabledClientSet: () => new Set(['codex']),
    document: { createElement: tag => tag === 'input' ? new Input() : new Element(tag) },
    async saveSettings(patch) {
      pendingSettingsPatches.add(patch);
      try { await new Promise((_, fail) => { reject = fail; }); }
      finally { pendingSettingsPatches.delete(patch); }
    },
    refillOpenClientHealthPanel() { panel = context.contextBarSettings(); }
  });
  vm.runInContext(functionsBetween('contextBarSettings', 'qoderCollectionControls'), context);
  panel = context.contextBarSettings();
  const input = id => findInput(panel, 'codexContextBar' + id);
  input('ShowSpeed').checked = false;
  const saving = input('ShowSpeed').listeners.get('change')();
  assert.ok(input('ShowUsage').disabled && input('ShowCache').disabled);
  assert.equal(input('ShowSpeed').checked, false);
  reject(new Error('write refused'));
  await saving;
  assert.equal(input('ShowSpeed').checked, true);
  assert.equal(input('ShowUsage').disabled, false);
});

for (const [key, id, initial] of [
  ['codexDotsEnabled', 'codexDotsInput', false],
  ['codexDotsVisible', 'codexDotsVisibleInput', true]
]) {
  for (const fail of [false, true]) {
    test(`${key} preserves pending choice across health refresh, then ${fail ? 'rolls back' : 'commits'}`, async () => {
      const state = { settings: { [key]: initial } };
      const pendingSettingsPatches = new Set();
      let resolveSave;
      let rejectSave;
      let current;
      let context;
      const render = () => {
        const next = context.clientHealthGroup({ id: 'collection', key: 'collection', state: 'local' }, [], 'codex');
        const nextInput = findInput(next, id);
        if (current) context.patchRenderedNode(current, nextInput);
        else current = nextInput;
      };
      context = vm.createContext({
        state, pendingSettingsPatches,
        document: { createElement: (tag) => tag === 'input' ? new Input() : new Element(tag) },
        HTMLInputElement: Input,
        Node: { TEXT_NODE: 3 }, t: (key) => key,
        refillOpenClientHealthPanel: render,
        async saveSettings(patch) {
          pendingSettingsPatches.add(patch);
          try {
            await new Promise((resolve, reject) => { resolveSave = resolve; rejectSave = reject; });
            Object.assign(state.settings, patch);
            render(); // settings push can precede the IPC promise settling
          } finally { pendingSettingsPatches.delete(patch); }
        }
      });
      vm.runInContext(functionsBetween('patchRenderedNode', 'fillClientHealthPanel')
        + functionsBetween('codexDotsSettingState', 'localDayKey'), context);
      render();
      current.checked = !initial;
      const saving = current.listeners.get('change')();
      render(); // health update while the old saved value is still in settings
      assert.equal(current.checked, !initial);
      assert.equal(current.disabled, true);
      assert.equal(pendingSettingsPatches.size, 1);
      await current.listeners.get('change')(); // a second interaction must not send another write
      assert.equal(pendingSettingsPatches.size, 1);
      if (fail) rejectSave(new Error('fixture write failed')); else resolveSave();
      await saving;
      assert.equal(current.checked, fail ? initial : !initial);
      assert.equal(current.disabled, false);
    });
  }
}
