'use strict';

// Also runnable as a headless Electron entry point with a scratch --user-data-dir.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker, isMainThread, workerData } = require('node:worker_threads');
const { createContextBarController } = require('../../src/electron/contextBar/controller');

const id = '00000000-0000-4000-8000-000000000001';
const digest = text => createHash('sha256').update(text).digest('hex');
const binding = { titleHash: digest('Synthetic'), projectHash: digest('Demo') };
const row = (type, payload) => JSON.stringify({ type, payload }) + '\n';
const meta = row('session_meta', { id, cwd: 'C:\\Demo' });
const question = row('response_item', {
  type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello world' }]
});

function fixture(root) {
  const dir = path.join(root, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'session_index.jsonl'), JSON.stringify({ id, thread_name: 'Synthetic' }) + '\n');
  const file = path.join(dir, id + '.jsonl');
  fs.writeFileSync(file, meta + question);
  return file;
}

function check(result, total) {
  assert.equal(result.status, 'estimated');
  assert.equal(result.total, total);
  assert.equal(result.counts.user, total);
  for (const value of [id, 'Synthetic', 'Demo', 'Hello world', binding.titleHash, binding.projectHash, '.jsonl']) {
    assert.ok(!JSON.stringify(result).includes(value));
  }
  assert.equal(require.cache[require.resolve('../../src/electron/contextBar/analyzer')], undefined);
  assert.equal(require.cache[require.resolve('gpt-tokenizer/encoding/o200k_base')], undefined);
}

async function exerciseWorker(root) {
  const file = fixture(root);
  const worker = new Worker(require.resolve('../../src/electron/contextBar/analysisWorker'), {
    workerData: { env: { CODEX_HOME: root, TOKSCALE_EXTRA_DIRS: '' } }
  });
  const request = { type: 'sample', binding };
  async function sample(expected = 'result', invalidated = false) {
    worker.postMessage(request);
    if (invalidated) {
      const [reset] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) });
      assert.equal(reset.type, 'invalidate');
    }
    const [reply] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) });
    assert.equal(reply.type, expected);
    return reply.analysis;
  }
  try {
    worker.postMessage(request);
    const [source] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) });
    assert.equal(source.type, 'source');
    request.sourceFingerprint = source.fingerprint;
    check(await sample(), 2);
    await sample('unchanged');
    request.expectedId = id.slice(0, -1) + '2';
    await sample('missing');
    delete request.expectedId;
    check(await sample(), 2);
    fs.appendFileSync(file, question + row('response_item', { type: 'reasoning', encrypted_content: 'Synthetic' }));
    const partial = await sample();
    assert.equal(partial.status, 'partial');
    assert.equal(partial.total, 4);
    fs.writeFileSync(file, meta + question);
    check(await sample('result', true), 2);
    fs.unlinkSync(file);
    await sample('missing', true);
    fs.writeFileSync(file, meta);
    assert.equal((await sample()).status, 'unavailable');
    worker.postMessage({ type: 'clear' });
    request.binding = null;
    request.lock = { sessionId: id, nativeSessionId: id };
    fs.appendFileSync(file, question);
    check(await sample(), 2);
    fs.writeFileSync(file, meta.replace(id, id.slice(0, -1) + '2'));
    await sample('missing', true);
    fs.writeFileSync(file, meta + question + question);
    check(await sample(), 4);
  } finally { await worker.terminate(); }
}

async function exerciseController(root, electron) {
  process.env.CODEX_HOME = root;
  process.env.TOKSCALE_EXTRA_DIRS = '';
  const stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  const stdin = Object.assign(new EventEmitter(), { end() {} });
  const helper = Object.assign(new EventEmitter(), { stdin, stdout });
  const states = new EventEmitter();
  const controller = createContextBarController({
    electron, launch: () => helper, onState: state => states.emit('state', state)
  });
  const pulse = () => stdout.emit('data', JSON.stringify({
    visible: true, dpi: 96, windowId: '123:99', rect: { x: 0, y: 0, width: 800, height: 800 },
    anchor: { x: 10, y: 400, width: 200, height: 40 }, binding
  }) + '\n');
  const interval = setInterval(pulse, 800);
  try {
    controller.configure({ enabled: true });
    pulse();
    const [state] = await once(states, 'state', { signal: AbortSignal.timeout(10000) });
    check(state.analysis, 4);
    fs.appendFileSync(path.join(root, 'sessions', id + '.jsonl'), question);
    const [updated] = await once(states, 'state', { signal: AbortSignal.timeout(10000) });
    check(updated.analysis, 6);
    // Keep both the foreground and transcript stable. Index-only changes
    // still need to revoke the old numbers and discover a later match.
    const index = path.join(root, 'session_index.jsonl');
    const original = fs.readFileSync(index);
    fs.writeFileSync(index, '');
    const [missing] = await once(states, 'state', { signal: AbortSignal.timeout(10000) });
    assert.equal(missing.status, 'unbound');
    assert.equal(missing.analysis, null);
    fs.writeFileSync(index, original);
    const [restored] = await once(states, 'state', { signal: AbortSignal.timeout(10000) });
    check(restored.analysis, 6);
  } finally {
    clearInterval(interval);
    controller.dispose();
  }
}

// Run the real worker with a synthetic junction and record opens before
// either the resolver or analyzer can see the synthetic transcripts.
function probe(t, root, destination = root) {
  const counts = new Int32Array(new SharedArrayBuffer(12));
  const worker = new Worker(__filename, { workerData: {
    env: { CODEX_HOME: root, TOKSCALE_EXTRA_DIRS: '' }, destination, counts
  } });
  t.after(() => worker.terminate());
  async function sample(request) {
    worker.postMessage(request);
    const [reply] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) });
    if (reply.type === 'source') {
      assert.ok(!request.sourceFingerprint);
      assert.match(reply.fingerprint, /^[a-f0-9]{64}$/);
      request.sourceFingerprint = reply.fingerprint;
      return sample(request);
    }
    return reply;
  }
  return { worker, counts, sample, restore: () => Atomics.store(counts, 2, 1) };
}

if (!isMainThread) {
  const { env, destination, counts } = workerData;
  const real = fs.realpathSync.native;
  const open = fs.openSync;
  fs.realpathSync.native = dir => !Atomics.load(counts, 2) && dir === path.join(env.CODEX_HOME, 'sessions')
    ? path.join(destination, 'sessions') : real(dir);
  fs.openSync = (file, ...args) => {
    if (file === path.join(env.CODEX_HOME, 'session_index.jsonl')) Atomics.add(counts, 0, 1);
    if (file === path.join(destination, 'sessions', id + '.jsonl')) Atomics.add(counts, 1, 1);
    return open(file, ...args);
  };
  require('../../src/electron/contextBar/analysisWorker');
} else if (process.versions.electron) {
  const electron = require('electron');
  assert.ok(electron.app.commandLine.getSwitchValue('user-data-dir'), 'Provide a dedicated scratch --user-data-dir');
  const root = fs.mkdtempSync(path.join(electron.app.getPath('userData'), 'synthetic-'));
  electron.app.disableHardwareAcceleration();
  electron.app.whenReady().then(async () => {
    await exerciseWorker(root);
    await exerciseController(root, electron);
    console.log('Electron context worker and controller passed', process.versions.electron);
    electron.app.exit(0);
  }).catch(error => {
    console.error(error);
    electron.app.exit(1);
  });
} else {
  const test = require('node:test');
  function workspace(t) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'context-worker-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
  }
  test('isolated worker handles append, truncation, disappearance and verified recovery', async t => {
    await exerciseWorker(workspace(t));
  });
  test('restarted worker rejects a redirected junction before opening the same locked key and UUID', async t => {
    const root = workspace(t);
    const other = path.join(root, 'other');
    fixture(root);
    fixture(other);
    const request = { type: 'sample', lock: { sessionId: id, nativeSessionId: id } };
    const first = probe(t, root);
    assert.equal((await first.sample(request)).type, 'result');
    await first.worker.terminate();
    const next = probe(t, root, other);
    const response = await next.sample(request);
    assert.equal(next.counts[1], 0);
    assert.equal(response.type, 'missing');
    next.restore();
    assert.equal((await next.sample(request)).type, 'result');
  });
  test('paged history updates invalidate prior results without sending page metadata', async t => {
    const root = workspace(t);
    const initial = fixture(root);
    const key = 'rollout-2026-12-11T08-00-00-' + id;
    const first = path.join(root, 'sessions', key + '.jsonl');
    fs.renameSync(initial, first);
    const payload = { id, session_id: id, cwd: 'C:\\Demo', history_mode: 'paginated' };
    const start = row('session_meta', payload) + question;
    fs.writeFileSync(first, start + question);
    const { sample, worker } = probe(t, root);
    const request = { type: 'sample', binding, confirm: true };
    check((await sample(request)).analysis, 4);
    request.expectedId = id; // force re-resolution just like the background follow guard
    const pageId = '00000000-0000-4000-8000-000000000002';
    const second = path.join(root, 'sessions', key + '_' + pageId + '.jsonl');
    const header = row('session_meta', { ...payload, history_base: {
      thread_id: id, end_ordinal_exclusive: 2, end_byte_offset: Buffer.byteLength(start)
    } });
    fs.writeFileSync(second, header + question + question);
    async function replaced(total) {
      const replies = [];
      const result = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('No page refresh')), 10000);
        function receive(message) {
          replies.push(message.type);
          if (message.type === 'invalidate') return;
          clearTimeout(timeout);
          worker.off('message', receive);
          resolve(message);
        }
        worker.on('message', receive);
      });
      worker.postMessage(request);
      const reply = await result;
      assert.deepEqual(replies, ['invalidate', 'result']);
      assert.equal(reply.confirmedId, id);
      assert.equal(reply.costProof, require('../../src/electron/contextBar/sessionCost').pageProof([key, key + '_' + pageId]));
      assert.ok(!JSON.stringify(reply).includes(pageId));
      check(reply.analysis, total);
    }
    await replaced(6);
    delete request.expectedId;
    fs.writeFileSync(first, start.replace('Hello world', '           '));
    await replaced(5);
    fs.appendFileSync(second, row('compacted', { replacement_history: [JSON.parse(question).payload] }));
    check((await sample(request)).analysis, 2);
  });

  test('a stable miss keeps the index warm until the selection or index changes', async t => {
    const root = workspace(t);
    fixture(root);
    const { sample, counts, worker } = probe(t, root);
    const request = { type: 'sample', binding: { ...binding, titleHash: digest('Absent') } };
    for (let i = 0; i < 3; i++) assert.equal((await sample(request)).type, 'missing');
    assert.equal(counts[0], 1);
    worker.postMessage({ type: 'clear' });
    assert.equal((await sample(request)).type, 'missing');
    assert.equal(counts[0], 2);
    fs.appendFileSync(path.join(root, 'session_index.jsonl'), JSON.stringify({ id, thread_name: 'Absent' }) + '\n');
    assert.equal((await sample(request)).type, 'result');
    assert.equal(counts[0], 3);
  });
}
