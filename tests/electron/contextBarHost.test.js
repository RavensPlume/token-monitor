'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createContextBarHost, normalizeContextBar, canLockLocalSession } = require('../../src/electron/contextBar/host');

const id = 'aaaaaaaa-0000-0000-0000-12345678';
const sessionId = 'rollout-2026-12-12-' + id;
const args = { client: 'codex', sessionId, snapshotSource: 1 };
const proof = '5'.repeat(64);
const detail = { found: true, client: 'codex', sessionId, canonicalSessionId: id, contextBarVerified: true, contextBarProof: proof };

function windowFixture() {
  const messages = [];
  const sender = { mainFrame: {}, send: (...params) => messages.push(params) };
  return { webContents: sender, isDestroyed: () => false, event: { sender, senderFrame: sender.mainFrame }, messages };
}

function fixture() {
  const main = windowFixture();
  let dashboard = windowFixture();
  const calls = [];
  let lock = null;
  let key;
  let local = true;
  const controller = {
    configure: (next) => {
      calls.push(next);
      if (key !== next.sourceKey || !next.enabled) lock = null;
      key = next.sourceKey;
    },
    setLock: (value) => { lock = value; return true; },
    getLockSuffix: () => lock?.nativeSessionId.slice(-8) || null,
    dispose: () => calls.push('controller:dispose')
  };
  const overlay = {
    configure: value => calls.push(value), close: () => calls.push('close'),
    dispose: () => calls.push('overlay:dispose'), owns: win => win === 'strip'
  };
  const host = createContextBarHost({ controller, overlay, main: () => main, dashboard: () => dashboard,
    isLocal: () => local });
  const settings = {
    deviceId: 'pc', hubMode: 'local', sessionTitlesEnabled: true, clients: 'claude,codex',
    codexContextBar: { enabled: true }, customScanPaths: { codex: ['trusted'], other: ['private'] }
  };
  const configure = (patch = {}, generation = 1, accountGeneration = 0) => {
    Object.assign(settings, patch);
    host.configure({ settings, generation, accountGeneration, language: 'zh-CN', theme: 'light' });
  };
  const read = (result = detail, request = args, event = dashboard.event) =>
    host.readDetail(event, request, async verify => verify ? result : { found: true });
  return { main, dashboard, calls, host, configure, read, get lock() { return lock; },
    replace: () => { dashboard = windowFixture(); }, remote: () => { local = false; } };
}

test('settings use explicit booleans, integer DIP offsets and no additional fields', () => {
  const defaults = { showSpeed: true, showCache: true, showUsage: true, followWindow: false,
    showUsageWarning: true, usageThreshold: 85, showCompactionWarning: true, compactionThreshold: 3 };
  assert.equal(normalizeContextBar({ followWindow: 'true' }).followWindow, false);
  assert.equal(normalizeContextBar({ followWindow: true }).followWindow, true);
  assert.deepEqual(normalizeContextBar(), { enabled: false, manual: false, offsetX: 0, offsetY: 0, ...defaults });
  assert.deepEqual(normalizeContextBar({ enabled: 'true', manual: 1, offsetX: Infinity, offsetY: {}, file: 'ignored' }),
    normalizeContextBar());
  assert.deepEqual(normalizeContextBar({ enabled: true, manual: true, offsetX: -200.6, offsetY: 4.3 }),
    { enabled: true, manual: true, offsetX: -201, offsetY: 4, ...defaults });
  assert.deepEqual(normalizeContextBar({ showCache: false, showUsage: 0, showSpeed: 'false' }),
    { ...normalizeContextBar(), showCache: false });
});

test('compaction warning migrates independently and accepts whole counts', () => {
  for (const compactionThreshold of [null, undefined, '3', 0, -3, 1.2, NaN, 1000]) {
    const prefs = normalizeContextBar({ compactionThreshold, showUsageWarning:false });
    assert.equal(prefs.compactionThreshold,3);
    assert.equal(prefs.showCompactionWarning,true);
    assert.equal(prefs.showUsageWarning,false);
  }
  for (const compactionThreshold of [1,3,125,999]) {
    const prefs = normalizeContextBar({ compactionThreshold, showCompactionWarning:false });
    assert.equal(prefs.compactionThreshold,compactionThreshold);
    assert.equal(prefs.showCompactionWarning,false);
  }
});

test('usage warning defaults on for older settings and rejects invalid saved percentages', () => {
  for (const usageThreshold of [undefined, null, '90', 0, -1, 85.1, 101, NaN, Infinity]) {
    const prefs = normalizeContextBar({ enabled: true, usageThreshold });
    assert.equal(prefs.showUsageWarning, true);
    assert.equal(prefs.usageThreshold, 85);
  }
  for (const usageThreshold of [1, 73, 100]) {
    const prefs = normalizeContextBar({ showUsageWarning: false, usageThreshold });
    assert.equal(prefs.showUsageWarning, false);
    assert.equal(prefs.usageThreshold, usageThreshold);
  }
});

test('metric preferences reach the overlay independently without invalidating a lock', async () => {
  const f = fixture();
  f.configure();
  const ticket = (await f.read()).contextBarTicket;
  f.host.set(f.dashboard.event, ticket, true);
  for (let mask = 0; mask < 8; mask++) {
    const flags = { showSpeed: !!(mask & 1), showCache: !!(mask & 2), showUsage: !!(mask & 4) };
    f.configure({ codexContextBar: { enabled: true, ...flags, usageThreshold: 91, showUsageWarning: false } });
    assert.equal(f.calls.at(-1).usageThreshold, 91);
    assert.equal(f.calls.at(-1).showUsageWarning, false);
    const { showSpeed, showCache, showUsage } = f.calls.at(-1);
    assert.deepEqual({ showSpeed, showCache, showUsage }, flags);
    assert.ok(f.lock);
    assert.equal(f.host.status(f.dashboard.event).ticket, ticket);
  }
  f.host.dispose();
});

test('local mode tolerates an absent source, synced mode requires current and unique local ownership', () => {
  const row = { sessionId, client: 'codex' };
  const device = { deviceId: 'pc', month: { sessions: { ['codex:' + sessionId]: row } } };
  const local = { generation: 1, deviceId: 'pc', mode: 'local', hubMode: 'local' };
  const synced = { ...local, mode: 'sync', hubMode: 'client', localDevice: device, stats: { devices: [device] } };
  assert.ok(canLockLocalSession({ ...args, snapshotSource: undefined }, local));
  assert.ok(!canLockLocalSession({ ...args, snapshotSource: 0 }, local));
  assert.ok(canLockLocalSession(args, synced));
  assert.ok(!canLockLocalSession({ ...args, snapshotSource: undefined }, synced));
  assert.ok(!canLockLocalSession(args, { ...synced, stats: null }));
  assert.ok(!canLockLocalSession(args, { ...synced, localDevice: null }));
  assert.ok(!canLockLocalSession(args, { ...synced, stats: { devices: [device, { ...device, deviceId: 'other' }] } }));
  assert.ok(!canLockLocalSession({ ...args, sessionId: 'remote' }, synced));
});

test('only dashboard main-frame native details issue a ticket and only main settings can unlock directly', async () => {
  const f = fixture();
  const event = f.dashboard.event;
  const subframe = { ...event, senderFrame: {} };
  const other = windowFixture().event;
  assert.equal((await f.read()).contextBarTicket, undefined);
  f.configure();
  assert.deepEqual(f.calls[0].customScanPaths, { codex: ['trusted'] });
  for (const sender of [subframe, other, f.main.event]) {
    assert.equal((await f.read(detail, args, sender)).contextBarTicket, undefined);
  }
  for (const patch of [{ found: false }, { error: 'read' }, { contextBarVerified: false },
    { client: 'claude' }, { canonicalSessionId: null }, { sessionId: 'different' }, { usageSource: 'codex-dots-local' }]) {
    assert.equal((await f.read({ ...detail, ...patch })).contextBarTicket, undefined);
  }
  const result = await f.read();
  const ticket = result.contextBarTicket;
  assert.ok(Number.isInteger(ticket));
  assert.equal(result.contextBarVerified, undefined);
  assert.equal(result.contextBarProof, undefined);
  for (const sender of [subframe, other, f.main.event]) assert.equal(f.host.set(sender, ticket, true), false);
  assert.equal(f.host.set(event, { sessionId, file: 'untrusted' }, true), false);
  assert.equal(f.host.set(event, ticket, true), true);
  assert.deepEqual(f.lock, { sessionId, nativeSessionId: id, scope: 'session', proof });
  assert.deepEqual(f.host.status(f.main.event), { enabled: true, suffix: '12345678' });
  assert.equal(f.host.status(event).locked, true);
  assert.equal(f.host.status(other), null);
  assert.equal(JSON.stringify(f.main.messages).includes(id), false);
  f.host.forget(event);
  assert.ok(f.lock);
  assert.equal(f.host.set(event, ticket, true), false);
  assert.equal(f.host.set(other, null, false), false);
  assert.equal(f.host.set(f.main.event, null, false), true);
  assert.equal(f.lock, null);
});

test('source, ownership and renderer races discard stale tickets without replacing the new detail', async () => {
  for (const change of [f => f.configure({}, 2), f => f.remote(), f => f.replace(), f => f.host.dispose(),
    f => f.host.forget(f.dashboard.event), f => f.read()]) {
    const f = fixture();
    f.configure();
    const old = await f.read();
    const late = f.read();
    await change(f);
    assert.equal((await late).contextBarTicket, undefined);
    assert.equal(f.host.set(f.dashboard.event, old.contextBarTicket, true), false);
  }
  const f = fixture();
  f.configure();
  const ticket = (await f.read()).contextBarTicket;
  f.remote();
  assert.equal(f.host.set(f.dashboard.event, ticket, true), false);
});

test('dashboard lock status follows page changes but not a replacement source', async () => {
  const f = fixture();
  f.configure();
  const ticket = (await f.read()).contextBarTicket;
  assert.ok(f.host.set(f.dashboard.event, ticket, true));
  const next = { ...args, sessionId: sessionId + '_later' };
  await f.read({ ...detail, sessionId: next.sessionId }, next);
  assert.equal(f.host.status(f.dashboard.event).locked, true);
  await f.read({ ...detail, contextBarProof:'6'.repeat(64) });
  assert.equal(f.host.status(f.dashboard.event).locked, false);
});

test('a changed local Codex account invalidates both the lock and the open detail', async () => {
  const f = fixture();
  f.configure({}, 1, 1);
  const ticket = (await f.read()).contextBarTicket;
  assert.ok(f.host.set(f.dashboard.event, ticket, true));
  f.configure({}, 1, 2);
  assert.equal(f.lock, null);
  assert.equal(f.host.set(f.dashboard.event, ticket, true), false);
});

test('manual placement preserves the lock, source and privacy changes clear it, disposal is final', async () => {
  for (const patch of [{ deviceId: 'next' }, { sessionTitlesEnabled: false }, { hubMode: 'client' },
    { customScanPaths: { codex: ['next'] } }, { clients: 'claude' }, { codexContextBar: { enabled: false } }]) {
    const f = fixture();
    f.configure();
    const ticket = (await f.read()).contextBarTicket;
    f.host.set(f.dashboard.event, ticket, true);
    f.configure({ codexContextBar: { enabled: true, manual: true, offsetX: 14 } });
    assert.ok(f.lock);
    f.configure(patch);
    assert.equal(f.lock, null);
    assert.equal(f.host.set(f.dashboard.event, ticket, true), false);
    f.host.dispose();
    const count = f.calls.length;
    f.configure();
    f.host.dispose();
    assert.equal(f.calls.length, count);
    assert.deepEqual(f.calls.slice(-2), ['controller:dispose', 'overlay:dispose']);
  }
});
