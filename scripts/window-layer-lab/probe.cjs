'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');
const path = require('node:path');
const { app, BrowserWindow, screen } = require('electron');
const os = require('./windows.cjs');
const { createFollower } = require('./follow.cjs');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});
const record = data => console.log('LAYER ' + JSON.stringify(data));
let stage = 'init';
const peers = [];
let focusEvents = 0;
function fail(error) {
  record({ stage, error: error.name, at: error.stack?.match(/(probe|windows|peer|follow)\.cjs:\d+/)?.[0],
    message: error.message.replaceAll(process.env.HOME, '[temp]').replace(/\d{4,}/g, '#').slice(0, 150) });
  for (const peer of peers) if (peer.connected) peer.disconnect();
  app.exit(1);
}
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
setTimeout(() => fail(Error('deadline')), 45000).unref();

async function launchPeer(role) {
  const peer = spawn(process.execPath, ['--user-data-dir=' + path.join(process.env.HOME, role),
    path.join(__dirname, 'peer.cjs'), '--' + role], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
  peers.push(peer);
  const lines = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  async function request(action, name, bounds) {
    if (action) peer.send({ action, name, bounds });
    const timer = setTimeout(() => fail(Error('peer timeout')), 6000);
    try {
      for (;;) {
        const { done, value } = await lines.next();
        if (done) {
          await wait(100);
          throw Error('peer stopped ' + peer.exitCode);
        }
        if (value.startsWith('PEER ')) {
          const message = JSON.parse(value.slice(5));
          if (message.error) throw Error(message.error);
          return message;
        }
      }
    } finally { clearTimeout(timer); }
  }
  assert.ok((await request()).ready);
  return request;
}

function makeStrip(bounds) {
  const win = new BrowserWindow({ ...bounds, show: false, transparent: true, opacity: 0,
    focusable: false, frame: false, type: 'toolbar', thickFrame: false, hasShadow: false,
    skipTaskbar: true, resizable: false, alwaysOnTop: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.on('focus', () => { focusEvents++; });
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setBounds(bounds);
  win.showInactive();
  return win;
}

async function run() {
  assert.equal(app.getPath('userData'), path.join(process.env.HOME, 'probe'));
  record({ stage, electron: process.versions.electron, cpu: require('node:os').availableParallelism(),
    screens: screen.getAllDisplays().length, dpi: screen.getPrimaryDisplay().scaleFactor });
  stage = 'peer';
  const targetRequest = await launchPeer('peer');
  const coverRequest = await launchPeer('cover');
  const [peer, other] = peers;
  const request = (action, name, bounds) =>
    (name === 'cover' ? coverRequest : targetRequest)(action, name, bounds);
  const area = screen.getPrimaryDisplay().workArea;
  // The production detail card needs 376 DIP plus the gap and toolbar.
  const box = { x: area.x + 40, y: area.y + 40, width: 540, height: process.argv.includes('--integrated') ? 550 : 400 };
  const bar = { x: box.x + 140, y: box.y + 330, width: 210, height: 24 };
  stage = 'fixtures';
  const target = await request('create', 'target', box);
  const cover = await request('create', 'cover', box);
  const strip = makeStrip(bar);
  const id = os.local(strip);
  const t = target.handle, c = cover.handle;
  async function coverAbove() {
    if (os.pid(t) !== peer.pid || os.pid(c) !== other.pid) throw Error('lab peer lost');
    if (!os.above(c, t)) await request('behind', 'target', c);
    assert.ok(os.above(c, t), 'fixture order');
  }
  assert.equal(new Set([process.pid, peer.pid, other.pid]).size, 3);
  assert.ok(os.pid(t) === peer.pid && os.pid(c) === other.pid);
  assert.ok(os.visible(t) && os.visible(c) && os.visible(id));
  await coverAbove();
  const styles = os.style(id);
  record({ stage, distinctProcesses: 3, sourceFormat: target.source === 'window:' + t + ':0', styles });
  assert.ok(styles.noActivate && styles.passThrough && !styles.topmost);
  const restoreFailures = [];
  async function control() {
    stage = 'control';
    strip.setAlwaysOnTop(true);
    await wait(80);
    record({ stage, enumerated: os.enumerate(id, c), topmost: os.style(id).topmost, coverTopmost: os.style(c).topmost });
    assert.ok(os.above(id, c) && os.style(id).topmost);
    record({ stage, globalTopmostCoversPeer: true });
  }
  async function layers() {
    stage = 'overlap';
    if (!os.above(id, c)) {
      await request('behind', 'cover', id);
      await coverAbove();
    }
    assert.ok(os.above(id, c) && os.above(c, t));
    assert.ok(!os.adjacent(id, t, true), 'cannot skip the visible cover');
    await request('hide', 'cover');
    await request('behind', 'target', c);
    assert.ok(!os.visible(c));
    assert.ok(os.placeAfter(strip, os.previous(c)));
    assert.ok(os.previous(t) === c && os.previous(c) === id && os.adjacent(id, t, true), 'hidden cover');
    await request('show', 'cover');
    await request('behind', 'cover', id);
    await request('behind', 'target', c);
    assert.ok(os.above(id, c) && os.above(c, t));
    stage = 'electron';
    let threw = false;
    try { strip.moveAbove(target.source); } catch { threw = true; }
    await wait(80);
    const ordered = () => os.above(c, id) && os.above(id, t);
    record({ stage, threw, ordered: ordered(), adjacent: os.previous(t) === id, topmost: os.style(id).topmost });
    assert.ok(!threw && ordered() && os.previous(t) === id && !os.style(id).topmost);
    function reset() {
      const moved = os.placeAfter(strip, t);
      const below = os.above(t, id);
      record({ stage, reset: true, moved, below, coverAbove: os.above(c, t) });
      assert.ok(moved && below && os.above(c, t));
    }
    stage = 'from-hwnd';
    reset();
    threw = false;
    const sourceId = h => 'window:' + h + ':0';
    try { strip.moveAbove(sourceId(t)); } catch { threw = true; }
    await wait(80);
    record({ stage, threw, ordered: ordered(), adjacent: os.previous(t) === id, topmost: os.style(id).topmost });
    assert.ok(!threw && ordered() && os.previous(t) === id && !os.style(id).topmost);
    stage = 'native';
    reset();
    const prev = os.previous(t);
    assert.ok(prev && prev !== id && !os.style(prev).topmost);
    const moved = os.placeAfter(strip, prev);
    await wait(80);
    record({ stage, moved, ordered: ordered(), adjacent: os.previous(t) === id, topmost: os.style(id).topmost });
    assert.ok(moved && ordered() && os.previous(t) === id && !os.style(id).topmost);
    async function exercise(strategy) {
      stage = strategy + '-follow';
      const card = makeStrip({ ...bar, y: bar.y - 166, width: 282, height: 150 });
      const p = os.local(card);
      card.hide();
      const follower = createFollower({ strip, card, peer: peer.pid, screen });
      const follow = (options = {}) => follower.step(t, [c], { strategy, ...options });
      const side = { ...box, x: box.x + 560, width: 220 };
      await request('move', 'cover', side);
      await coverAbove();
      assert.ok(os.placeAfter(strip, t) && os.above(t, id));
      let state = follow({ hover: true });
      assert.ok(state.shown && state.card && !state.blocked && ordered());
      assert.ok(os.previous(id) === p && os.above(c, p));
      assert.ok(os.style(p).passThrough && os.style(p).noActivate && !os.style(p).topmost);
      assert.ok(![p, id, t, c].includes(os.foreground()));
      stage = strategy + '-covered';
      await request('move', 'cover', { ...box, height: 100 });
      assert.ok(follow({ hover: true }).card, 'unrelated top overlap');
      await request('move', 'cover', { ...box, y: box.y + 210, height: 65 });
      state = follow({ hover: true });
      assert.ok(state.shown && !state.blocked && !state.card && !os.visible(p), 'card area obstructed');
      await request('move', 'cover', { ...box, x: box.x + 380, width: 120 });
      state = follow({ hover: true });
      assert.ok(state.blocked && !state.card && ordered(), 'only part of the strip is covered');
      await request('move', 'cover', box);
      assert.ok(follow({ hover: true }).blocked && ordered(), 'full overlap');
      await request('move', 'cover', area);
      assert.ok(follow({ hover: true }).blocked && ordered() && !os.visible(p), 'work-area cover');
      await request('hide', 'cover');
      assert.ok(follow({ hover: true }).card && os.previous(id) === p, 'cover removed');
      await request('show', 'cover');
      await coverAbove();
      assert.ok(follow({ hover: true }).blocked && !os.visible(p) && ordered(), 'cover returns');
      await request('move', 'cover', side);
      stage = strategy + '-move';
      let worst = 0;
      for (let i = 0; i < 24; i++) {
        const bounds = { ...box, x: box.x + i, y: box.y + i % 5, width: box.width - i * 3, height: box.height + i };
        await request('move', 'target', bounds);
        // Some frameworks raise their own window when bounds change.
        await coverAbove();
        assert.ok(os.placeAfter(strip, t));
        const before = performance.now();
        const result = follow();
        worst = Math.max(worst, performance.now() - before);
        const r = strip.getBounds();
        assert.ok(result.shown && !result.blocked && ordered(), 'order after movement ' + i);
        assert.ok(Math.abs(r.x - (bounds.x + bounds.width - 282)) <= 2 &&
          Math.abs(r.y - (bounds.y + bounds.height - 60)) <= 2, 'anchor after move ' + i);
      }
      await request('move', 'target', box);
      stage = strategy + '-minimize';
      await request('minimize', 'target');
      await wait(180);
      assert.ok(!os.visible(t) && !follow().shown && !os.visible(id));
      await request('restore', 'target');
      await wait(180);
      const beforeRestore = os.above(c, t);
      let restored = follow();
      let retries = 0;
      while (!restored.shown && retries < 4) {
        assert.ok(!os.visible(id) && !os.visible(p), 'uncertain state must hide');
        await wait(100);
        retries++;
        restored = follow();
      }
      record({ stage, retries, targetVisible: os.visible(t), beforeRestore, afterRestore: os.above(c, t),
        adjacent: os.previous(t) === id, shown: restored.shown, reason: restored.reason, facts: restored.facts,
        scans: os.scans, relative: os.enumerate(id, t) });
      assert.ok(os.visible(t) && os.above(c, t) === beforeRestore, 'target and cover order unchanged');
      if (!restored.shown) {
        restoreFailures.push(strategy);
        assert.ok(!os.visible(id) && !os.visible(p), 'failed restore must stay hidden');
      } else assert.ok(os.adjacent(id, t, strategy === 'auto'));
      if (strategy === 'auto' && restored.shown) {
        stage = 'post-restore';
        const times = [];
        const startRepairs = follower.repairs.electron + follower.repairs.native;
        for (let n = 0; n < 20; n++) {
          await wait(100);
          const start = performance.now();
          const result = follow();
          times.push(performance.now() - start);
          assert.ok(result.shown && os.visible(id) && !os.style(id).topmost && os.adjacent(id, t, true));
          assert.ok(os.above(c, t) === beforeRestore && ![t, c, id, p].includes(os.foreground()));
        }
        times.sort((a, b) => a - b);
        record({ stage, steps: times.length, p95Ms: +times[18].toFixed(3), worstMs: +times[19].toFixed(3),
          repairs: follower.repairs.electron + follower.repairs.native - startRepairs });
      }
      await request('behind', 'target', c);
      assert.ok(follow().shown && ordered(), 'restore then cover again');
      stage = strategy + '-lifecycle';
      await request('hide', 'target');
      assert.ok(!follow().shown);
      await request('show', 'target');
      await request('behind', 'target', c);
      assert.ok(follow().shown && os.previous(t) === id);
      for (const signal of [{ sameDesktop: false }, { verified: false }, { gap: false }]) {
        assert.ok(!follow(signal).shown && !os.visible(id) && !os.visible(p));
        assert.ok(follow().shown);
      }
      const second = await request('create', 'second', { ...box, x: box.x + 80 });
      await request('behind', 'second', c);
      assert.ok(follower.step(second.handle, [c], { strategy }).shown);
      assert.ok(os.previous(second.handle) === id);
      await request('close', 'second');
      assert.ok(!follower.step(second.handle, [c], { strategy }).shown);
      assert.ok(!os.visible(id));
      assert.ok(follow().shown);
      follower.stop('disabled');
      card.destroy();
      assert.ok(!os.visible(id) && !os.pid(p));
      record({ stage: strategy + '-scenarios', movements: 24, worstStepMs: +worst.toFixed(3),
        repairs: follower.repairs, inactive: ![t, c, id].includes(os.foreground()), success: restored.shown });
    }
    for (const strategy of ['electron', 'native', 'auto']) await exercise(strategy);
    record({ stage: 'restore-summary', restoreFailures });
    stage = 'recovery';
    const detail = makeStrip({ ...bar, y: bar.y - 166, width: 282, height: 150 });
    detail.hide();
    await coverAbove();
    const common = { strip, card: detail, peer: peer.pid, screen };
    for (const fault of ['throw', 'noop', 'both']) {
      strip.showInactive();
      reset();
      const forced = createFollower({ ...common,
        electronMove() { if (fault === 'throw') throw Error('simulated'); },
        nativeMove: fault === 'both' ? () => false : os.placeAfter });
      const result = forced.step(t, [c]);
      assert.deepEqual(forced.repairs, { electron: 1, native: 1 });
      if (fault === 'both') assert.ok(!result.shown && !os.visible(id) && !detail.isVisible());
      else assert.ok(result.shown && ordered() && os.previous(t) === id);
      record({ stage, fault, shown: result.shown });
    }
    stage = 'natural';
    const follower = createFollower(common);
    assert.ok(follower.step(t, [c]).shown);
    const delays = [];
    let pos = box;
    let moving = false;
    let begin = 0;
    let drift = 0;
    let misses = 0;
    // Independent cadence: no repositioning the overlay from the move request.
    const timer = setInterval(() => {
      const state = follower.step(t, [c]);
      if (!state.shown) { misses++; return; }
      const actual = strip.getBounds();
      if (moving && Math.abs(actual.x - (pos.x + pos.width - 282)) <= 2 &&
          Math.abs(actual.y - (pos.y + pos.height - 60)) <= 2 && os.adjacent(id, t, true)) {
        moving = false;
        delays.push(performance.now() - begin);
      }
    }, 100);
    try {
      for (let i = 0; i < 15; i++) {
        await wait((i * 17) % 98);
        pos = { ...box, x: box.x + (i % 2 ? 10 : 40), height: box.height - (i * 3) };
        begin = performance.now();
        moving = true;
        await request('move', 'target', pos);
        if (!os.adjacent(id, t, true)) drift++;
        while (moving && performance.now() - begin < 750) await wait(5);
        assert.ok(!moving && os.above(c, id), 'did not follow without forced Z change');
      }
    } finally { clearInterval(timer); }
    assert.equal(delays.length, 15);
    assert.equal(misses, 0);
    delays.sort((a, b) => a - b);
    record({ stage, moves: delays.length, pollMs: 100, misses, drift, repairs: follower.repairs,
      medianMs: +delays[7].toFixed(1), worstMs: +delays[14].toFixed(1) });
    follower.stop('end');
    detail.destroy();
    stage = 'performance';
    const idleCard = makeStrip({ ...bar, y: bar.y - 166, width: 282, height: 150 });
    const idle = createFollower({ strip, card: idleCard, peer: peer.pid, screen });
    async function sample(tracking) {
      if (tracking) assert.ok(idle.step(t, [c]).shown);
      else idle.stop('disabled');
      await wait(400);
      const before = { ...idle.repairs };
      const readings = [];
      const read = os.readBytes();
      const cpu = process.cpuUsage();
      const start = performance.now();
      for (let i = 0; i < 50; i++) {
        await wait(100);
        if (!tracking) continue;
        const now = performance.now();
        assert.ok(idle.step(t, [c]).shown);
        readings.push(performance.now() - now);
      }
      const elapsed = performance.now() - start;
      const { user, system } = process.cpuUsage(cpu);
      const readKiB = (os.readBytes() - read) / 1024;
      const memory = await process.getProcessMemoryInfo();
      readings.sort((a, b) => a - b);
      record({ stage, tracking, steps: readings.length, elapsedMs: Math.round(elapsed),
        cpuMs: +((user + system) / 1000).toFixed(2), readKiB: +readKiB.toFixed(2),
        privateMiB: +(memory.private / 1024).toFixed(2), workingSetMiB: +(memory.residentSet / 1024).toFixed(2),
        stepP95Ms: tracking ? +readings[47].toFixed(3) : null,
        repairs: idle.repairs.electron + idle.repairs.native - before.electron - before.native });
    }
    await sample(false);
    await sample(true);
    idle.stop('end');
    idleCard.destroy();
  }
  async function occlusion() {
    stage = 'coverage';
    const hoverCard = makeStrip({ ...bar, y: bar.y - 166, width: 282, height: 150 });
    hoverCard.hide();
    const coverage = createFollower({ strip, card: hoverCard, peer: peer.pid, screen });
    const update = () => coverage.step(t, [c], { strategy: 'coverage', hover: true });
    await request('move', 'target', box);
    await request('move', 'cover', { ...box, x: box.x + 558 });
    await coverAbove();
    assert.ok(update().card && os.visible(id) && os.style(id).topmost);
    await request('move', 'cover', { ...box, y: box.y + 210, height: 65 });
    const partial = update();
    assert.ok(partial.shown && !partial.card);
    await request('move', 'cover', box);
    // Check the interval between overlap and the next notification.
    const gapRisk = os.visible(id) && os.above(id, c);
    assert.equal(update().reason, 'covered');
    assert.ok(!os.visible(id) && !hoverCard.isVisible());
    await request('hide', 'cover');
    assert.ok(update().shown && os.visible(id));
    await request('minimize', 'target');
    await wait(180);
    assert.ok(!update().shown && !os.visible(id));
    await request('restore', 'target');
    await wait(180);
    assert.ok(update().shown && os.visible(id));
    coverage.stop('end');
    hoverCard.destroy();
    record({ stage, knownCoverHidden: true, recovered: true, topmostBeforeNotice: gapRisk });
  }
  if (process.argv.includes('--integrated')) {
    stage = 'integrated';
    strip.hide();
    await require('./integrated.cjs')({ box, t, c, pid: peer.pid, coverAbove, request, record });
  } else if (process.argv.includes('--topmost')) await control();
  else if (process.argv.includes('--coverage')) await occlusion();
  else await layers();
  stage = 'cleanup';
  assert.equal((await request('status')).focusEvents, 0);
  assert.equal((await request('status', 'cover')).focusEvents, 0);
  assert.equal(focusEvents, 0);
  assert.ok(![t, c, id].includes(os.foreground()));
  strip.destroy();
  for (const child of peers) {
    const stopped = once(child, 'exit');
    child.send({ action: 'quit' });
    assert.equal((await stopped)[0], 0);
  }
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  assert.ok(!os.pid(t) && !os.pid(c) && !os.pid(id));
  assert.ok(!restoreFailures.includes('auto'), 'automatic restoration could not be confirmed');
  record({ stage: 'done', focusEvents, windows: BrowserWindow.getAllWindows().length });
}
app.whenReady().then(run).then(() => app.exit(0), fail);
