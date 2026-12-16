'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createBindingResolver, createPinnedBindingResolver } = require('../../src/electron/contextBar/binding');

const A = '01234567-aaaa-7111-9222-333333333333';
const B = '01876543-bbbb-7111-9222-333333333333';
const name = (id) => 'rollout-2026-11-15T12-00-00-' + id;
const hash = text => createHash('sha256').update(text).digest('hex');
const signal = (title, project = '项目') => ({ binding: { titleHash: hash(title), projectHash: hash(project) } });
const indexRow = (id, title) => JSON.stringify({ id, thread_name: title }) + '\n';
const meta = (id, cwd = 'C:\\demo\\项目\\', source = 'vscode') =>
  JSON.stringify({ type: 'session_meta', payload: { id, cwd, source } }) + '\n';

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'context-binding-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const home = path.join(root, '.codex');
  const extra = path.join(root, 'custom');
  const resolve = createBindingResolver({ homeDir: root, env: {}, customScanPaths: { codex: [extra] } });
  function index(rows, dir = home) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'session_index.jsonl');
    fs.writeFileSync(file, rows);
    return file;
  }
  function rollout(key, header, dir = home, section = 'sessions') {
    const parent = path.join(dir, section, '2026', '11', '15');
    fs.mkdirSync(parent, { recursive: true });
    const file = path.join(parent, key + '.jsonl');
    fs.writeFileSync(file, header);
    return file;
  }
  return { home, extra, index, rollout, resolve };
}

test('matches B1 NFC and Unicode whitespace while preserving case and returning only worker fields', t => {
  const { resolve, rollout, index } = fixture(t);
  index(indexRow(A, ' \tCafe\u0301\u0085 \u3000项目  '));
  const file = rollout(name(A), meta(A, '/other/项目/') + 'unparseable later content');
  assert.deepEqual(resolve(signal('Café 项目')), { mode: 'auto', file, sessionId: name(A), nativeSessionId: A });
  assert.equal(resolve(signal('café 项目')), null);
  assert.equal(resolve(signal('Café 项目', '别处')), null);
});

test('a same-key mirror under another title withdraws only the cost proof', t => {
  const { home, extra, index, rollout } = fixture(t);
  index(indexRow(A, 'active'));
  index(indexRow(A, 'old'), extra);
  rollout(name(A), meta(A));
  const source = createPinnedBindingResolver({ env: { CODEX_HOME: home }, customScanPaths: { codex: [extra] } });
  const get = () => source.resolveWithReason(signal('active'));
  assert.ok(get().costProof);
  const mirror = rollout(name(A), meta(A), extra);
  assert.equal(get().hit.nativeSessionId, A);
  assert.equal(get().costProof, '');
  fs.unlinkSync(mirror);
  assert.ok(get().costProof);
});

test('switches A/B/A without reusing a result after a missing signal, new chat or another window', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'first') + indexRow(B, 'second'));
  rollout(name(A), meta(A));
  rollout(name(B), meta(B));
  assert.equal(resolve(signal('first')).nativeSessionId, A);
  for (const req of [{}, { binding: null }, { binding: { titleHash: hash('first') } }, signal('new')]) {
    assert.equal(resolve(req), null);
  }
  assert.equal(resolve(signal('second')).nativeSessionId, B);
  assert.equal(resolve(signal('first')).nativeSessionId, A);
});

test('collapsed sidebar requires verified header and exactly one title across all project roots', t => {
  const { resolve, index, rollout, extra } = fixture(t);
  const header = { binding: { titleHash: hash('unique'), headerVerified: true } };
  const key = name(A);
  index(indexRow(A, 'unique'));
  rollout(key, meta(A));
  assert.equal(resolve(header)?.nativeSessionId, A);
  assert.equal(resolve({ binding: { titleHash: hash('unique') } }), null);
  assert.equal(resolve({ binding: { ...header.binding, projectHash: hash('wrong') } }), null);
  index(indexRow(B, 'unique'), extra);
  assert.equal(resolve(header), null);
  rollout(B, meta(B, '/other/project'), extra);
  assert.equal(resolve(header), null);
  assert.equal(resolve(signal('unique')), null, 'opening the sidebar cannot prove current project membership');
  assert.equal(resolve({ ...header, lock: { sessionId: key, nativeSessionId: A } }).mode, 'locked');
  index(indexRow(B, 'new title'), extra);
  assert.equal(resolve(header)?.nativeSessionId, A);
  rollout(key, meta(B));
  assert.equal(resolve(header), null);
});

const temporary = signal('Scratch', '临时会话');
const scratchDir = 'C:\\Users\\demo\\Documents\\Codex\\2026-12-12\\auto-name';
const statePath = home => path.join(home, '.codex-global-state.json');
function projectless(home, ids) {
  fs.writeFileSync(statePath(home), JSON.stringify({ 'projectless-thread-ids': ids }));
}

test('temporary group accepts only a verified projectless ID in the matching home', t => {
  const { resolve, index, rollout, home, extra } = fixture(t);
  index(indexRow(A, 'Scratch'), extra);
  const file = rollout(name(A), meta(A, scratchDir), extra);
  index('');
  projectless(home, [A]);
  assert.equal(resolve(temporary), null);
  projectless(extra, [B, A]);
  assert.deepEqual(resolve(temporary), { mode: 'auto', file, sessionId: name(A), nativeSessionId: A });
  assert.equal(resolve(signal('Scratch', 'unrelated')), null);
  projectless(extra, [B]);
  assert.equal(resolve(temporary), null);
  assert.equal(resolve({ binding: { titleHash: hash('Scratch'), headerVerified: true } })?.nativeSessionId, A);
  assert.equal(resolve({ ...temporary, lock: { sessionId: name(A), nativeSessionId: A } })?.mode, 'locked');
  projectless(extra, [A]);
  fs.writeFileSync(file, meta(B, scratchDir));
  assert.equal(resolve(temporary), null);
  fs.writeFileSync(file, meta(A, scratchDir, 'subagent'));
  assert.equal(resolve(temporary), null);
});

function desktopProjects(home, { name = '临时会话', projectId = 'folder', ids = [], assignments = {
  [A]: { projectKind: 'local', projectId }
}, projects = { [projectId]: { id: projectId, name, rootPaths: ['D:\\work\\' + name] } }, scope = 'global' } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, '.codex-global-state.sqlite'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS settings(scope TEXT, key TEXT, value TEXT, PRIMARY KEY(scope,key))');
    const put = db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?)');
    for (const [key, record] of Object.entries({
      'thread-project-assignments': assignments, 'local-projects': projects, 'projectless-thread-ids': ids
    })) put.run(scope, key, JSON.stringify(record));
  } finally { db.close(); }
}

const movedScratch = { binding: { ...temporary.binding, pageVerified: true } };

test('a moved paginated session can belong to a real local project called 临时会话', t => {
  const { home, extra, index, rollout, resolve } = fixture(t);
  index(indexRow(A, 'Scratch'));
  const prefix = page({ cwd: 'D:\\old' }) + question('one');
  rollout(name(A), prefix);
  const next = rollout(name(A) + '_' + B, page({ cwd: 'D:\\old', history_base: from(A, prefix, 2) }));
  desktopProjects(home);
  assert.equal(resolve(movedScratch)?.file, next);
  assert.equal(resolve(temporary), null, 'the sidebar alone cannot prove a moved project');
  index(indexRow(B, 'Scratch'), extra);
  assert.equal(resolve(movedScratch), null, 'the same name in another home remains ambiguous');
});

test('desktop project evidence overrides stale JSON and never borrows another scope or home', t => {
  const { home, extra, index, rollout, resolve } = fixture(t);
  index(indexRow(A, 'Scratch'));
  index('', extra);
  rollout(name(A), meta(A, scratchDir));
  projectless(home, [A]);
  desktopProjects(extra);
  desktopProjects(home, { scope: 'other' });
  assert.equal(resolve(movedScratch), null);
  desktopProjects(home, { ids: [A], assignments: {}, projects: {} });
  assert.equal(resolve(temporary)?.nativeSessionId, A);
  desktopProjects(home, { name: 'Different' });
  assert.equal(resolve(movedScratch), null);
  desktopProjects(home, { ids: [A] });
  assert.equal(resolve(movedScratch), null, 'conflicting virtual and physical assignment');
});

test('a changed, remote or incomplete assignment cannot be bypassed by a verified title', t => {
  const { home, index, rollout, resolve } = fixture(t);
  index(indexRow(A, 'Scratch'));
  rollout(name(A), meta(A, scratchDir));
  const moved = { binding: { ...signal('Scratch', 'new folder').binding, pageVerified: true } };
  desktopProjects(home, { name: 'new folder' });
  assert.equal(resolve(moved)?.nativeSessionId, A);
  desktopProjects(home, { name: 'other' });
  assert.equal(resolve(moved), null);
  desktopProjects(home, { name: 'new folder', assignments: { [A]: { projectKind: 'remote', projectId: 'folder' } } });
  assert.equal(resolve(moved), null);
  desktopProjects(home, { projects: {} });
  assert.equal(resolve(moved), null);
  desktopProjects(home, { projects: { folder: { id: 'wrong', name: 'new folder', rootPaths: ['D:\\real'] } } });
  assert.equal(resolve(moved), null);
});

test('malformed desktop records or two projects with the same displayed name cannot establish a move', t => {
  const { home, index, rollout, resolve } = fixture(t);
  index(indexRow(A, 'Scratch'));
  rollout(name(A), meta(A, scratchDir));
  desktopProjects(home, { assignments: null, ids: [A] });
  assert.equal(resolve(movedScratch), null);
  desktopProjects(home, { ids: null });
  assert.equal(resolve(movedScratch), null);
  desktopProjects(home, { projects: {
    folder: { id: 'folder', name: '临时会话', rootPaths: ['D:\\first'] },
    another: { id: 'another', name: '临时会话', rootPaths: ['D:\\second'] }
  } });
  assert.equal(resolve(movedScratch), null);
  desktopProjects(home);
  assert.equal(resolve(movedScratch)?.nativeSessionId, A);
});

test('temporary and physical groups sharing a name cannot select a duplicate title', t => {
  const { resolve, index, rollout, extra } = fixture(t);
  index(indexRow(A, 'Scratch'));
  rollout(A, meta(A, 'D:\\临时会话'));
  assert.equal(resolve(temporary)?.nativeSessionId, A);
  index(indexRow(B, 'Scratch'), extra);
  rollout(B, meta(B, scratchDir), extra);
  projectless(extra, [B]);
  assert.equal(resolve(temporary), null);
  index('');
  assert.equal(resolve(temporary)?.nativeSessionId, B);
  index(indexRow(A, 'Scratch') + indexRow(B, 'Scratch'), extra);
  rollout(A, meta(A, 'C:\\Other'), extra);
  assert.equal(resolve(temporary), null);
  assert.equal(resolve(signal('Scratch', 'Other')), null);
  assert.equal(resolve({ lock: {sessionId:A, nativeSessionId:A} }), null, 'the exact key is duplicated across roots');
  assert.equal(resolve({ lock: {sessionId:B, nativeSessionId:B} })?.nativeSessionId, B);
});

test('temporary membership rejects incomplete, malformed, oversized and changing state', t => {
  const { resolve, index, rollout, home } = fixture(t);
  index(indexRow(A, 'Scratch'));
  rollout(A, meta(A, scratchDir));
  const state = statePath(home);
  for (const data of ['{', 'null', '{}', JSON.stringify({ nested: { 'projectless-thread-ids': [A] } }),
    JSON.stringify({ 'projectless-thread-ids': A })]) {
    fs.writeFileSync(state, data);
    assert.equal(resolve(temporary), null);
  }
  projectless(home, [A]);
  fs.appendFileSync(state, ' '.repeat(16 * 1024 * 1024));
  assert.equal(resolve(temporary), null);
  projectless(home, [A]);
  const open = fs.openSync;
  const read = fs.readSync;
  let stateFd;
  let changed = false;
  t.mock.method(fs, 'openSync', (p, ...args) => {
    const fd = open(p, ...args);
    if (p === state) stateFd = fd;
    return fd;
  });
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    const n = read(fd, ...args);
    if (fd === stateFd && !changed) {
      changed = true;
      projectless(home, []);
    }
    return n;
  });
  assert.equal(resolve(signal('Scratch', 'auto-name'))?.nativeSessionId, A);
  assert.equal(resolve(signal('Scratch', 'elsewhere')), null);
  assert.equal(stateFd, undefined);
  assert.equal(resolve(temporary), null);
  assert.ok(changed);
  assert.equal(resolve(temporary), null);
});

test('uses only the last title per ID, invalidates a warm cache on append, truncation and deletion', t => {
  const { resolve, index, rollout } = fixture(t);
  const file = index(indexRow(A, 'old') + indexRow(A, 'now') + indexRow(A, 'now'));
  rollout(name(A), meta(A));
  assert.equal(resolve(signal('old')), null);
  assert.equal(resolve(signal('now')).nativeSessionId, A);
  fs.appendFileSync(file, '{"id":');
  assert.equal(resolve(signal('now')), null);
  index(indexRow(A, 'now'));
  assert.equal(resolve(signal('now')).nativeSessionId, A);
  fs.appendFileSync(file, indexRow(A, ''));
  assert.equal(resolve(signal('now')), null);
  index(indexRow(A, 'now'));
  assert.equal(resolve(signal('now')).nativeSessionId, A);
  fs.unlinkSync(file);
  assert.equal(resolve(signal('now')), null);
});

test('a historical directory alone cannot disambiguate titles across homes', t => {
  const { resolve, index, rollout, extra } = fixture(t);
  index(indexRow(A, 'title'));
  rollout(name(A), meta(A));
  assert.equal(resolve(signal('title')).nativeSessionId, A);
  index(indexRow(B, 'title'), extra);
  assert.equal(resolve(signal('title')), null);
  const file = rollout(B, meta(B, '/else/another'), extra);
  assert.equal(resolve(signal('title')), null);
  assert.equal(resolve(signal('title', 'another')), null);
  assert.equal(resolve({ lock: { nativeSessionId: B, sessionId: B } }).file, file);
  fs.writeFileSync(file, meta(B, '/another/项目'));
  assert.equal(resolve(signal('title')), null);
});

test('does not borrow an index across roots, trust a filename UUID, or search past the header', t => {
  const { resolve, index, rollout, extra } = fixture(t);
  index(indexRow(A, 'title'));
  rollout(name(A), meta(A), extra);
  assert.equal(resolve(signal('title')), null);
  const key = name(A) + '_' + name(B);
  const file = rollout(key, meta(B) + meta(A));
  assert.equal(resolve(signal('title')), null);
  fs.writeFileSync(file, '{"type":"response_item"}\n' + meta(A));
  assert.equal(resolve(signal('title')), null);
  fs.writeFileSync(file, meta(A));
  assert.equal(resolve(signal('title')).sessionId, key);
  fs.writeFileSync(file, meta(B));
  assert.equal(resolve(signal('title')), null);
});

test('rejects child sessions and incomplete metadata for automatic matching', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  for (const source of [{ subagent: { thread_spawn: { parent_thread_id: B } } }, 'subagent']) {
    rollout(A, meta(A, '/dir/项目', source));
    assert.equal(resolve(signal('title')), null);
  }
  rollout(A, meta(A, ''));
  assert.equal(resolve(signal('title')), null);
});

test('explicit locks bypass the index but require an exact local key and verified native ID', t => {
  const { resolve, index, rollout, extra } = fixture(t);
  const key = name(A) + '_' + name(B);
  const file = rollout(key, meta(B), extra, 'archived_sessions');
  const lock = { sessionId: key, canonicalSessionId: B };
  assert.deepEqual(resolve({ lock }), { file, mode: 'locked', nativeSessionId: B, sessionId: key });
  index(indexRow(A, 'title'));
  rollout(A, meta(A));
  const auto = signal('title');
  assert.equal(resolve({ ...auto, lock }).nativeSessionId, B);
  for (const bad of [{}, { sessionId: key }, { ...lock, nativeSessionId: A },
    { sessionId: key, nativeSessionId: A }, { ...lock, sessionId: '../' + key },
    { ...lock, sessionId: file }, { ...lock, sessionId: 'x:stream' }, { ...lock, sessionId: B }]) {
    assert.equal(resolve({ ...auto, lock: bad }), null);
  }
  assert.equal(resolve({ ...auto, lock: null }).mode, 'auto');
  fs.unlinkSync(file);
  assert.equal(resolve({ lock }), null);
});

const C = '01876543-bbbb-7111-9222-333333333334';
const paginated = { id: A, session_id: A, cwd: 'C:\\demo\\项目', source: 'vscode', thread_source: 'agent_created_thread',
  creator_user_id: 'user', creator_account_id: 'account', account_scoped: true, history_mode: 'paginated' };
const page = (props = {}) => JSON.stringify({ type: 'session_meta', payload: { ...paginated, ...props } }) + '\n';
const question = (text) => JSON.stringify({ type: 'response_item', payload: {
  type: 'message', role: 'user', content: [{ type: 'input_text', text }]
} }) + '\n';
const from = (parent, prefix, ordinal) => ({ thread_id: parent, end_byte_offset: Buffer.byteLength(prefix), end_ordinal_exclusive: ordinal });

function catalog(home) {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(home, 'state_5.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,history_mode TEXT,creator_user_id TEXT,creator_account_id TEXT)');
  db.close();
  return (page, account = 'account') => {
    const writer = new DatabaseSync(file);
    try { writer.prepare('INSERT OR REPLACE INTO threads VALUES (?,?,?,?,?)').run(A,page,'paginated','user',account); }
    finally { writer.close(); }
  };
}

test('an authoritative page resolves a revert and keeps abandoned suffixes out', t => {
  const { home, index, rollout, resolve } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  const { analyze } = createContextAnalyzer({count:s=>s.length});
  index(indexRow(A,'history'));
  const req=signal('history');
  const keep=page()+question('a');
  const first=rollout(name(A),keep+question('abandoned'));
  const old=rollout(name(A)+'_'+B,page({history_base:from(A,keep,2)})+question('old'));
  const selected=rollout(name(A)+'_'+C,page({history_base:from(A,keep,2)})+question('chosen'));
  assert.equal(resolve(req),null);
  const point=catalog(home);
  point(selected);
  assert.equal(resolve(req)?.file,selected);
  const solver=createPinnedBindingResolver({env:{CODEX_HOME:home}});
  const seed={sessionId:name(A),nativeSessionId:A};
  const {proof}=solver.resolveWithReason({lock:seed});
  const pin={lock:{...seed,scope:'session',proof}};
  assert.equal(solver.resolve(pin)?.file,selected);
  assert.equal(analyze(resolve(req)).counts.user,7);
  point(old);
  assert.equal(analyze(resolve(req)).counts.user,4);
  assert.equal(solver.resolve(pin)?.file,old);
  point(first);
  assert.equal(resolve(req),null,'an obsolete non-leaf is not a fallback');
  point(selected,'another');
  assert.equal(resolve(req),null);
  assert.equal(solver.resolve(pin),null);
  point(path.join(home,'untrusted',path.basename(selected)));
  assert.equal(resolve(req),null);
  point(selected);
  fs.writeFileSync(selected, page()+question('fresh'));
  assert.equal(analyze(resolve(req)).counts.user,5);
});

test('a known missing catalog path cannot serve previous numbers; no row preserves a unique chain', t => {
  const { home,index,rollout,resolve }=fixture(t);
  index(indexRow(A,'history'));
  const root=page()+question('a');
  rollout(name(A),root);
  const tip=rollout(name(A)+'_'+B,page({history_base:from(A,root,2)}));
  const req=signal('history');
  const point=catalog(home);
  assert.equal(resolve(req)?.file,tip);
  point(tip+'.zst');
  assert.equal(resolve(req),null,'a missing explicitly compressed page cannot select an old plain copy');
  point(tip+'.unavailable');
  assert.equal(resolve(req),null);
  const list = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (p,...args) => {
    if (p === home) throw Object.assign(new Error('denied'),{code:'EACCES'});
    return list(p,...args);
  });
  assert.equal(resolve(req),null,'cannot disprove a catalog row on read failure');
});

test('follows the only paginated chain across dates, replaying exactly the inherited byte ranges once', t => {
  const { index, rollout, resolve } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  const title = '测试 · 三段';
  index(indexRow(A, title));
  const root = page() + question('甲乙');
  const middle = page({ history_base: from(A, root, 2) }) + question('abc');
  const leaf = page({ history_base: from(B, middle, 4) }) + question('tail');
  const current = rollout(name(A) + '_' + C, leaf);
  const first = rollout(name(A), root + question('not inherited'));
  const second = rollout(name(A) + '_' + B, middle + question('excluded'));
  const tomorrow = path.join(path.dirname(current), '..', '16');
  fs.mkdirSync(tomorrow);
  const moved = path.join(tomorrow, path.basename(current));
  fs.renameSync(current, moved);
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(first, future, future);
  const header = { binding: { titleHash: hash(title), headerVerified: true } };
  for (const req of [signal(title), header]) {
    assert.equal(resolve(req)?.file, moved);
    assert.equal(resolve(req).nativeSessionId, A);
  }
  assert.equal(resolve(signal(title, 'wrong')), null);
  const analyze = createContextAnalyzer({ count: text => text.length }).analyze;
  const hit = resolve(header);
  assert.equal(analyze(hit).counts.user, 9);
  fs.appendFileSync(moved, question('!'));
  assert.equal(analyze(resolve(header)).counts.user, 10);
  assert.equal(analyze(resolve(header)).counts.user, 10);
  const beforeRewrite = resolve(header);
  fs.writeFileSync(second, middle.replace('abc', 'def') + question('different tail'));
  assert.equal(analyze(beforeRewrite), null);
  assert.equal(analyze(resolve(header)).counts.user, 10);
  fs.unlinkSync(second);
  assert.equal(resolve(header), null);
});

test('a session pin follows the same verified id across pages but a file check stays exact', t => {
  const { index, rollout, resolve, extra, home } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  const meter = n => JSON.stringify({type:'event_msg',payload:{type:'token_count',info:{
    last_token_usage:{total_tokens:n},model_context_window:100}}})+'\n';
  index(indexRow(A,'pin'));
  const root = page()+question('past')+meter(60);
  const mid = page({history_base:from(A,root,3)})+question('new')+meter(70);
  rollout(name(A),root);
  const seed = rollout(name(A)+'_'+B,mid);
  const file = {sessionId:path.basename(seed,'.jsonl'),nativeSessionId:A};
  const {proof} = createPinnedBindingResolver({env:{CODEX_HOME:home}}).resolveWithReason({lock:file});
  const follow = {lock:{...file,scope:'session',proof}};
  const read = req => createContextAnalyzer({ count:s=>s.length }).analyze(resolve(req));
  assert.deepEqual(read(follow),read(signal('pin')));
  assert.equal(read(follow).counts.user,7);
  rollout(name(A)+'_'+C,page({history_base:from(B,mid,6)})+question('latest')+meter(90));
  assert.equal(read(follow).context.contextTokens,90);
  assert.equal(read({lock:file}).context.contextTokens,70);
  assert.equal(read({lock:{...file,scope:'file'}}).counts.user,3);
  index(indexRow(B,'pin')+indexRow(A,'renamed'));
  assert.equal(read(follow).counts.user,13);
  assert.equal(resolve({lock:{...file,scope:'arbitrary'}}),null);
  assert.equal(resolve({lock:{...file,sessionId:'rollout-missing',scope:'session',proof}}),null);
  rollout(name(A),root,extra);
  assert.equal(resolve(follow),null,'do not change homes or merge duplicate sources');
});

test('a verified session cannot be taken over from another account or home with the same file key', t => {
  const { home, extra, rollout, index } = fixture(t);
  const file = rollout(name(A), page() + question('one'));
  index(indexRow(A,'title'));
  const r = createPinnedBindingResolver({env:{CODEX_HOME:home}, customScanPaths:{codex:[extra]}});
  const seed = r.resolveWithReason(signal('title'));
  assert.match(seed.proof,/^[0-9a-f]{64}$/);
  const lock = { sessionId:name(A), nativeSessionId:A, scope:'session', proof:seed.proof };
  assert.equal(r.resolve({lock}).file,file);
  fs.writeFileSync(file,page({creator_account_id:'other'})+question('two'));
  assert.equal(r.resolve({lock}),null);
  const {createContextAnalyzer}=require('../../src/electron/contextBar/analyzer');
  assert.equal(createContextAnalyzer({count:s=>s.length}).analyze({...seed.hit,leafVersion:seed.leafVersion}),null);
  fs.renameSync(file,path.join(home,'moved'));
  rollout(name(A),page(),extra);
  assert.equal(r.resolve({lock}),null);
});

test('a moved session needs independent page confirmation and a globally unique indexed title', t => {
  const { index, resolve, rollout, extra } = fixture(t);
  const req = signal('moved', 'new folder');
  index(indexRow(A, 'moved'));
  const file = rollout(name(A), page());
  assert.equal(resolve(req), null);
  req.binding.pageVerified = true;
  assert.equal(resolve(req)?.file, file);
  assert.equal(resolve({ binding: { ...req.binding, projectHash: hash('临时会话') } }), null);
  assert.equal(resolve({ binding: { ...req.binding, pageVerified: 'true' } }), null);
  index(indexRow(B, 'moved'), extra);
  rollout(name(B), meta(B, 'C:\\old'), extra);
  assert.equal(resolve(req), null);
  assert.equal(resolve({ binding: { ...req.binding, projectHash: hash('项目') } }), null);
});

test('a moved thread must never yield a same-title neighbour, including an archived one', t => {
  const { home, index, rollout, resolve } = fixture(t);
  const req = signal('same', 'Demo');
  req.binding.pageVerified = true;
  const first = rollout(name(A), meta(A, 'C:\\Old'));
  index(indexRow(A, 'same'));
  assert.equal(resolve(req)?.file, first);
  const second = rollout(name(B), meta(B, 'C:\\Demo'));
  for (const order of [[A,B],[B,A]]) {
    index(order.map(id => indexRow(id, 'same')).join(''));
    assert.equal(resolve(req), null);
    assert.equal(resolve(signal('same','Demo')), null);
    assert.equal(resolve({ binding: { titleHash: hash('same'), headerVerified: true } }), null);
  }
  fs.renameSync(second, path.join(home, 'other'));
  rollout(name(B), meta(B,'C:\\Demo'), home, 'archived_sessions');
  const resolver = createPinnedBindingResolver({ env: { CODEX_HOME: home } });
  assert.deepEqual(resolver.resolveWithReason(req), { hit: null, reason: 'ambiguous' });
  index(indexRow(A,'same') + indexRow(B,'renamed'));
  assert.equal(resolver.resolve(req)?.file, first);
});

test('unreadable compressed continuations do not expose an older plain page', t => {
  const { home, index, rollout, resolve } = fixture(t);
  index(indexRow(A, 'old'));
  const file = rollout(name(A), meta(A));
  fs.writeFileSync(path.join(path.dirname(file), name(A)+'_'+B+'.jsonl.zst'), 'damaged');
  assert.equal(resolve(signal('old')), null);
  const resolver = createPinnedBindingResolver({env:{CODEX_HOME:home}});
  assert.deepEqual(resolver.resolveWithReason(signal('old')), {hit:null,reason:'history-unresolved'});
  assert.deepEqual(resolver.resolveWithReason(signal('not yet named')), {hit:null,reason:'waiting'});
});

test('session activity excludes the fork parent and includes the verified same-session continuation once', t => {
  const { index, resolve, rollout } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  const done = (turn_id,duration_ms) => JSON.stringify({type:'event_msg',payload:{type:'task_complete',turn_id,duration_ms}})+'\n';
  const compacted = JSON.stringify({type:'compacted',payload:{message:'short'}})+'\n';
  index(indexRow(A, 'fork'));
  const parent = page({ id:C,session_id:C }) + compacted + done('parent',90000);
  rollout(name(C),parent);
  const branch = {thread_source:'user',forked_from_id:C,forked_from_ordinal_exclusive:3};
  const first = page({...branch,history_base:from(C,parent,3)}) + compacted + done('first',12000);
  rollout(name(A),first + done('discarded',2000));
  rollout(name(A)+'_'+B,page({...branch,history_base:from(A,first,6)}) + compacted + done('tip',3000));
  const hit = resolve(signal('fork'));
  assert.ok(hit);
  const result = createContextAnalyzer({count:text=>text.length}).analyze(hit);
  assert.equal(result.activity.workMs,15000);
  assert.equal(result.activity.compactions,2);
});

test('an explicit fork replays just the declared parent prefix before the child and its later pages', t => {
  const { index, resolve, rollout } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  index(indexRow(A, 'fork'));
  const req = signal('fork', 'moved');
  req.binding.pageVerified = true;
  const origin = { id: C, session_id: C };
  const inherited = page(origin) + question('abc');
  const parent = rollout(name(C), inherited + question('not in the fork'));
  const branch = { thread_source: 'user', forked_from_id: C, forked_from_ordinal_exclusive: 2 };
  const root = page({ ...branch, history_base: from(C, inherited, 2) }) + question('de');
  const file = rollout(name(A), root + question('excluded after next page'));
  const analyze = createContextAnalyzer({ count: text => text.length }).analyze;
  assert.equal(resolve(req)?.file, file);
  const tip = rollout(name(A) + '_' + B, page({ ...branch, history_base: from(A, root, 4) }) + question('f'));
  for (const request of [req, { binding: { titleHash: hash('fork'), headerVerified: true } }]) {
    const hit = resolve(request);
    assert.equal(hit?.file, tip);
    assert.equal(hit.nativeSessionId, A);
    assert.equal(analyze(hit).counts.user, 6);
  }
  for (const override of [{ creator_user_id: 'other' }, { creator_account_id: 'other' },
    { source: 'subagent' }, { cwd: 'C:\\elsewhere' }, { id: B }, { session_id: B }]) {
    fs.writeFileSync(parent, page({ ...origin, ...override }) + question('abc'));
    assert.equal(resolve(req), null);
  }
  fs.writeFileSync(parent, inherited);
  fs.writeFileSync(file, page({ ...branch, history_base: from(C, inherited, 3) }) + question('de'));
  assert.equal(resolve(req), null);
  fs.writeFileSync(file, root);
  const duplicate = rollout(C, inherited, undefined, 'archived_sessions');
  assert.equal(resolve(req), null);
  fs.unlinkSync(duplicate);
  fs.renameSync(parent, path.join(path.dirname(parent), name(B) + '_' + C + '.jsonl'));
  assert.equal(resolve(req), null, 'a page suffix alone cannot authenticate a fork parent');
  fs.unlinkSync(path.join(path.dirname(parent), name(B) + '_' + C + '.jsonl'));
  assert.equal(resolve(req), null);
});

test('a fork can name a continuation of its parent without inheriting later work', t => {
  const { index, resolve, rollout } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  index(indexRow(A, 'fork'));
  const parent = { id: C, session_id: C, thread_source: 'user' };
  const start = page(parent) + question('一');
  const middle = page({ ...parent, history_base: from(C, start, 2) }) + question('二三');
  const fork = page({ thread_source: 'user', forked_from_id: C, forked_from_ordinal_exclusive: 4,
    history_base: from(B, middle, 4) }) + question('fork');
  const branch = rollout(name(A), fork);
  const continuation = rollout(name(C) + '_' + B, middle + question('excluded'));
  const root = rollout(name(C), start + question('excluded'));
  const later = '01876543-bbbb-7111-9222-333333333335';
  rollout(name(C) + '_' + later, page({ ...parent, history_base: from(B, middle, 4) }) + question('excluded'));
  const sidebar = signal('fork', 'moved');
  sidebar.binding.pageVerified = true;
  const { analyze } = createContextAnalyzer({ count: text => text.length });
  for (const req of [sidebar, { binding: { titleHash: hash('fork'), headerVerified: true } }]) {
    const hit = resolve(req);
    assert.equal(hit?.file, branch);
    assert.equal(hit.nativeSessionId, A);
    assert.deepEqual(hit.prefixes.map(p => p.file), [root, continuation]);
    assert.equal(analyze(hit).counts.user, 7);
  }
  fs.appendFileSync(branch, question('!'));
  assert.equal(analyze(resolve(sidebar)).counts.user, 8);
  fs.appendFileSync(continuation, question('ignored'));
  assert.equal(analyze(resolve(sidebar)).counts.user, 8);
});

test('a fork cannot substitute an unrelated, missing, cyclic or ambiguous parent page', t => {
  const { index, resolve, rollout, extra } = fixture(t);
  index(indexRow(A, 'fork'));
  const req = signal('fork');
  const parent = { id: C, session_id: C };
  const start = page(parent) + question('a');
  const base = from(C, start, 2);
  const prefix = page({ ...parent, history_base: base }) + question('b');
  const branch = { forked_from_id: C, forked_from_ordinal_exclusive: 4, history_base: from(B, prefix, 4) };
  const file = rollout(name(A), page(branch));
  const root = rollout(name(C), start);
  rollout(name(C) + '_' + B, prefix, extra);
  assert.equal(resolve(req), null, 'do not borrow from another home');
  const current = rollout(name(C) + '_' + B, prefix);
  assert.equal(resolve(req)?.file, file);
  for (const override of [
    { id: B, session_id: B }, { session_id: B }, { history_mode: 'other' }, { thread_source: 'subagent' },
    { source: 'cli' }, { creator_account_id: 'other' }, { cwd: 'D:\\elsewhere' }, { history_base: null },
    { history_base: { ...base, thread_id: B } }, { history_base: { ...base, thread_id: A } },
    { history_base: { ...base, end_byte_offset: base.end_byte_offset - 1 } },
    { history_base: { ...base, end_ordinal_exclusive: 5 } }
  ]) {
    fs.writeFileSync(current, page({ ...parent, history_base: base, ...override }) + question('b'.repeat(200)));
    assert.equal(resolve(req), null, JSON.stringify(override));
  }
  fs.writeFileSync(current, prefix);
  fs.writeFileSync(root, page({ ...parent, creator_user_id: 'other' }) + question('a'));
  assert.equal(resolve(req), null);
  fs.writeFileSync(root, start);
  fs.writeFileSync(file, page({ ...branch, forked_from_ordinal_exclusive: 5 }));
  assert.equal(resolve(req), null);
  fs.writeFileSync(file, page(branch));
  rollout(name(C) + '_' + B, prefix, undefined, 'archived_sessions');
  assert.equal(resolve(req), null);
});

test('replays a fork of a fork and can stop within inherited history', t => {
  const {index,resolve,rollout}=fixture(t);
  const {analyze}=require('../../src/electron/contextBar/analyzer').createContextAnalyzer({count:s=>s.length});
  const start=page({id:C,session_id:C})+question('aa');
  const root=rollout(name(C),start+question('ignored'));
  const middleMeta={id:B,session_id:B,forked_from_id:C,forked_from_ordinal_exclusive:2,history_base:from(C,start,2)};
  const middle=page(middleMeta)+question('bbb');
  const second=rollout(name(B),middle+question('not in child'));
  const child=(parent,text,n)=>page({forked_from_id:B,forked_from_ordinal_exclusive:n,history_base:from(parent,text,n)})+question('cccc');
  const tip=rollout(name(A),child(B,middle,4));
  index(indexRow(A,'nested'));
  const read=()=>resolve(signal('nested'));
  assert.equal(read()?.file,tip);
  assert.deepEqual(read().prefixes.map(p=>p.file),[root,second]);
  assert.equal(analyze(read()).counts.user,9);
  fs.writeFileSync(tip,child(C,start,2));
  assert.equal(analyze(read()).counts.user,6);
  fs.writeFileSync(tip,child(C,start+question('ignored'),2));
  assert.equal(read(),null);
  fs.writeFileSync(tip,child(B,middle,4));
  fs.writeFileSync(second,page({...middleMeta,forked_from_id:A,history_base:from(A,start,2)})+question('bbb'));
  assert.equal(read(),null);
});

test('a selected continuation cannot silently revise the fork ordinal', t => {
  const {index,resolve,rollout}=fixture(t);
  const original=page({id:C,session_id:C})+question('abc');
  rollout(name(C),original);
  const branch={forked_from_id:C,forked_from_ordinal_exclusive:2};
  const start=page({...branch,history_base:from(C,original,2)})+question('a');
  rollout(name(A),start);
  const middle=page({...branch,forked_from_ordinal_exclusive:1,history_base:from(A,start,4)})+question('b');
  rollout(name(A)+'_'+B,middle);
  const id='01876543-bbbb-7111-9222-333333333337';
  rollout(name(id),page({id,session_id:id,forked_from_id:A,forked_from_ordinal_exclusive:6,history_base:from(B,middle,6)}));
  index(indexRow(id,'child')+indexRow(A,'parent'));
  assert.equal(resolve(signal('child')),null);
  assert.equal(resolve(signal('parent')),null);
});

test('a nested fork must never replay a complete line after the declared ordinal', t=>{
  const {index,rollout,resolve}=fixture(t);
  const start=page({id:C,session_id:C})+question('1')+question('must not be inherited');
  const end=start+question('3');
  rollout(name(C),end);
  rollout(name(B),page({id:B,session_id:B,forked_from_id:C,forked_from_ordinal_exclusive:4,history_base:from(C,end,4)}));
  rollout(name(A),page({forked_from_id:B,forked_from_ordinal_exclusive:2,history_base:from(C,start,2)}));
  index(indexRow(A,'nested'));
  const hit=resolve(signal('nested'));
  const {analyze}=require('../../src/electron/contextBar/analyzer').createContextAnalyzer({count:s=>s.length});
  assert.equal(hit && analyze(hit),null);
});

test('a malformed paginated identity cannot bypass the catalog through legacy fallback',t=>{
  const {home,index,rollout,resolve}=fixture(t);
  index(indexRow(A,'wrong'));
  const file=rollout(name(A),page({session_id:B}));
  catalog(home)(file+'.missing');
  assert.equal(resolve(signal('wrong')),null);
});

test('a nested cutoff cannot underflow the ancestor page start',t=>{
  const {index,resolve,rollout}=fixture(t);
  const old=page({id:C,session_id:C})+question('abc');
  rollout(name(C),old);
  const mid=page({id:B,session_id:B,forked_from_id:C,forked_from_ordinal_exclusive:2,history_base:from(C,old,2)})+question('two');
  rollout(name(B),mid+question('three'));
  const id='01876543-bbbb-7111-9222-333333333336';
  rollout(name(id),page({id,session_id:id,forked_from_id:B,forked_from_ordinal_exclusive:5,history_base:from(B,mid+question('three'),5)}));
  rollout(name(A),page({forked_from_id:id,forked_from_ordinal_exclusive:1,history_base:from(B,mid,1)}));
  index(indexRow(A,'child'));
  assert.equal(resolve(signal('child')),null);
});

test('different working directories require a verified reciprocal Git worktree link', t => {
  const {home,index,rollout,resolve}=fixture(t);
  const source=path.join(home,'source'), work=path.join(home,'Demo');
  const admin=path.join(source,'.git','worktrees','task');
  fs.mkdirSync(admin,{recursive:true});fs.mkdirSync(work);
  fs.writeFileSync(path.join(work,'.git'),'gitdir: '+admin.replaceAll('\\','/')+'\n');
  fs.writeFileSync(path.join(admin,'commondir'),'../..\n');
  index(indexRow(A,'checkout'));
  const prior=page({id:B,session_id:B,cwd:source})+question('before');
  rollout(name(B),prior);
  const root={cwd:work,forked_from_id:B,forked_from_ordinal_exclusive:2,history_base:from(B,prior,2)};
  const file=rollout(name(A),page(root)+question('after'));
  const read=()=>resolve(signal('checkout','Demo'));
  assert.equal(read(),null);
  fs.writeFileSync(path.join(admin,'gitdir'),path.join(work,'.git')+'\n');
  assert.equal(read()?.file,file);
  fs.writeFileSync(file,page({...root,creator_account_id:'unexpected'}));
  assert.equal(read(),null);
  fs.writeFileSync(file,page(root));
  fs.writeFileSync(path.join(admin,'gitdir'),path.join(home,'another','.git')+'\n');
  assert.equal(read(),null);
});

test('reads a compressed tip and compressed ancestors using decoded byte boundaries', t => {
  const {index, rollout, resolve}=fixture(t);
  const zlib=require('node:zlib');
  const {analyze}=require('../../src/electron/contextBar/analyzer').createContextAnalyzer({count:s=>s.length});
  index(indexRow(A,'history'));
  const root=page()+question('你好');
  const file=rollout(name(A),root+question('ignored'));
  const req=signal('history');
  const leaf=page({history_base:from(A,root,2)})+question('active');
  const next=path.join(path.dirname(file),name(A)+'_'+B+'.jsonl.zst');
  fs.writeFileSync(next,zlib.zstdCompressSync(leaf));
  assert.equal(resolve(req)?.file,next);
  assert.equal(analyze(resolve(req)).counts.user,8);
  fs.writeFileSync(file+'.zst',zlib.zstdCompressSync(fs.readFileSync(file)));
  assert.equal(resolve(req),null,'two representations require disambiguation');
  fs.renameSync(file,file+'.retired');
  assert.equal(analyze(resolve(req)).counts.user,8);
  fs.writeFileSync(next,zlib.zstdCompressSync(leaf+question('!')));
  assert.equal(analyze(resolve(req)).counts.user,9);
  fs.writeFileSync(next,Buffer.from('damaged'));
  assert.equal(resolve(req),null);
});

test('a cold history exceeding the replay budget is rejected before tokenization',t=>{
  const { index,rollout,resolve }=fixture(t);
  index(indexRow(A,'large'));
  const file=rollout(name(A),page()+question('x'.repeat(16384)));
  const actual=fs.lstatSync(file,{bigint:true});
  for(const method of ['lstatSync','fstatSync']){
    const original=fs[method];
    t.mock.method(fs,method,(...args)=>{
      const stat=original(...args);
      if(stat?.ino===actual.ino && stat.dev===actual.dev)stat.size=129n*1024n*1024n;
      return stat;
    });
  }
  assert.equal(resolve(signal('large')),null);
});

test('a valid 33-page chain uses a bounded header budget and caches only verified metadata',t=>{
  const { index,rollout,resolve }=fixture(t);
  index(indexRow(A,'many'));
  let prior=page()+question('q'), parent=A;
  rollout(name(A),prior);
  for(let n=2;n<=33;n++){
    const id='00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    prior=page({history_base:from(parent,prior,2*n-2)})+question('q');
    parent=id;
    rollout(name(A)+'_'+id,prior);
  }
  const req=signal('many');
  const hit=resolve(req);
  assert.equal(hit?.prefixes.length,32);
  const read=t.mock.method(fs,'readSync');
  assert.equal(resolve(req)?.prefixes.length,32);
  assert.ok(read.mock.calls.reduce((n,c)=>n+c.result,0)<1024,'warm read should reuse verified headers');
  assert.equal(require('../../src/electron/contextBar/analyzer').createContextAnalyzer({count:s=>s.length}).analyze(hit).total,33);
});

test('a continuation without its parent evidence must not become a standalone session', t => {
  const { index, rollout, resolve } = fixture(t);
  index(indexRow(A, 'title'));
  const standalone = rollout(name(A) + '_' + B, page());
  assert.equal(resolve(signal('title')), null);
  fs.writeFileSync(standalone, page({ history_base: null }));
  assert.equal(resolve(signal('title')), null);
  fs.unlinkSync(standalone);
  rollout(name(A), page({ history_base: from(B, page(), 1) }));
  assert.equal(resolve(signal('title')), null);
});

test('rejects disconnected cycles and revokes a chain rewritten during replay', t => {
  const { index, resolve, rollout } = fixture(t);
  const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');
  index(indexRow(A, 'title'));
  const req = signal('title');
  const root = page() + question('abc');
  const first = rollout(name(A), root);
  const middle = page({ history_base: from(A, root, 2) }) + question('abc');
  const second = rollout(name(A) + '_' + B, page({ history_base: from(C, middle, 4) }) + question('abc'));
  rollout(name(A) + '_' + C, page({ history_base: from(B, middle, 4) }) + question('abc'));
  assert.equal(resolve(req), null);
  fs.writeFileSync(second, middle);
  const hit = resolve(req);
  assert.ok(hit);
  let changed = false;
  const { analyze } = createContextAnalyzer({ count: text => {
    if (!changed) {
      changed = true;
      fs.appendFileSync(first, question('extra'));
    }
    return text.length;
  } });
  assert.equal(analyze(hit), null);
  assert.ok(changed);
  assert.equal(analyze(resolve(req)).counts.user, 9);
});

test('paginated files cannot bypass identity, ownership, project or duplicate checks', t => {
  const { index, rollout, resolve, extra } = fixture(t);
  index(indexRow(A, 'title'));
  const req = { binding: { titleHash: hash('title'), headerVerified: true } };
  const root = page() + question('abc');
  const base = from(A, root, 2);
  const key = name(A) + '_' + B;
  const first = rollout(name(A), root);
  const second = rollout(key, page({ history_base: base }));
  assert.equal(resolve(req)?.file, second);
  for (const override of [
    { id: B }, { session_id: C }, { creator_account_id: 'other' }, { creator_user_id: 'other' },
    { account_scoped: false }, { cwd: 'D:\\other\\项目' }, { source: 'subagent' }, { thread_source: 'subagent' },
    { source: 'cli' }, { thread_source: 'guardian_review' },
    { history_mode: 'unknown' }, { history_base: null }, { history_base: { ...base, thread_id: C } },
    { history_base: { ...base, thread_id: B } }, { history_base: { ...base, end_byte_offset: 1 } },
    { history_base: { ...base, end_byte_offset: base.end_byte_offset - 1 } },
    { history_base: { ...base, end_byte_offset: base.end_byte_offset + 20 } },
    { history_base: { ...base, end_ordinal_exclusive: -1 } }
  ]) {
    fs.writeFileSync(second, page({ history_base: base, ...override }));
    assert.equal(resolve(req), null, JSON.stringify(override));
  }
  fs.writeFileSync(second, page({ history_base: base }));
  const fork = rollout(name(A) + '_' + C, page({ history_base: base }));
  assert.equal(resolve(req), null);
  fs.unlinkSync(fork);
  const copy = rollout(key, page({ history_base: base }), undefined, 'archived_sessions');
  assert.equal(resolve(req), null);
  fs.unlinkSync(copy);
  assert.equal(resolve({ lock: { sessionId: name(A), nativeSessionId: A } }).file, first);
  assert.equal(resolve({ lock: { sessionId: key, nativeSessionId: A } }).file, second);
  fs.unlinkSync(first);
  assert.equal(resolve(req), null);
  index(indexRow(A, 'title'), extra);
  rollout(name(A), root, extra);
  assert.equal(resolve(signal('title')), null);
});

test('does not keep a stale file after rename, duplicates or disappearance', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const file = rollout(name(A), meta(A));
  const req = signal('title');
  assert.equal(resolve(req).file, file);
  const renamed = path.join(path.dirname(file), A + '.jsonl');
  fs.renameSync(file, renamed);
  assert.equal(resolve(req).file, renamed);
  rollout(name(A), meta(A));
  assert.equal(resolve(req), null);
  fs.unlinkSync(renamed);
  assert.equal(resolve(req).file, file);
  fs.unlinkSync(file);
  assert.equal(resolve(req), null);
});

test('recovers from a removed duplicate even with unchanged directory timestamps', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const file = rollout(name(A), meta(A));
  const duplicate = rollout(A, meta(A));
  const dir = path.dirname(file);
  const stat = fs.lstatSync(dir, { bigint: true });
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, options) => p === dir ? stat : lstat(p, options));
  assert.equal(resolve(signal('title')), null);
  fs.unlinkSync(duplicate);
  assert.equal(resolve(signal('title')).file, file);
});

test('invalidates a successful match when a duplicate appears with unchanged directory timestamps', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const file = rollout(name(A), meta(A));
  const dir = path.dirname(file);
  const stat = fs.lstatSync(dir, { bigint: true });
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, options) => p === dir ? stat : lstat(p, options));
  assert.equal(resolve(signal('title')).file, file);
  rollout(A, meta(A));
  assert.equal(resolve(signal('title')), null);
});

test('rejects an earlier page rewritten while reading a later one', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const original = page()+question('earlier');
  const earlier = rollout(name(A), original);
  const later = rollout(name(A)+'_'+B, page({history_base:from(A,original,2)}));
  const request = signal('title');
  assert.equal(resolve(request).file, later);
  const open = fs.openSync;
  let rewritten = false;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = open(file, ...args);
    if (file === later && !rewritten) {
      fs.writeFileSync(earlier, meta(A, 'C:\\different'));
      rewritten = true;
    }
    return fd;
  });
  assert.equal(resolve(request), null);
  assert.ok(rewritten);
});

test('rejects the same ID in two indexed roots even if only one matches the project', t => {
  const { resolve, index, extra, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  index(indexRow(A, 'title'), extra);
  rollout(A, meta(A));
  rollout(A, meta(A, 'D:\\other'), extra);
  assert.equal(resolve(signal('title')), null);
});

test('checks the opened file identity before reading any bytes', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const expected = rollout(name(A), meta(A));
  const other = rollout(B, meta(A));
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (p, ...args) => open(p === expected ? other : p, ...args));
  const read = t.mock.method(fs, 'readSync');
  assert.equal(resolve({ lock: { sessionId: name(A), nativeSessionId: A } }), null);
  assert.equal(read.mock.callCount(), 0);
});

test('skips discovery without a signal, caches only stable index matches and never opens unrelated records', t => {
  const { resolve, index, rollout } = fixture(t);
  const idx = index(indexRow(A, 'title') + indexRow(B, 'other'));
  const unrelated = rollout(name(B), meta(B));
  const draft = rollout('draft-' + A, meta(A));
  rollout(name(A), meta(A) + 'x'.repeat(2 ** 20));
  const opendir = t.mock.method(fs, 'opendirSync');
  const open = t.mock.method(fs, 'openSync');
  const read = t.mock.method(fs, 'readSync');
  assert.equal(resolve({ binding: null }), null);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(resolve(signal('title')).nativeSessionId, A);
  const scans = opendir.mock.callCount();
  assert.ok(scans > 0);
  assert.equal(resolve(signal('title')).nativeSessionId, A);
  assert.ok(opendir.mock.callCount() > scans);
  assert.equal(open.mock.calls.filter(call => call.arguments[0] === idx).length, 1);
  assert.ok(!open.mock.calls.some(call => [unrelated, draft].includes(call.arguments[0])));
  assert.ok(read.mock.calls.reduce((sum, call) => sum + call.result, 0) < 2 ** 20);
});

function junction(t, target, link) {
  try { fs.symlinkSync(target, link, 'junction'); }
  catch (error) {
    if (error.code !== 'EPERM') throw error;
    // Restricted Windows test processes cannot create junctions.
    fs.mkdirSync(link);
    const real = fs.realpathSync.native;
    t.mock.method(fs.realpathSync, 'native', dir => dir === link ? target : real(dir));
  }
}

test('a local sqlite junction does not disable unrelated plain sessions, but cannot be retargeted', t => {
  const { home, index, rollout }=fixture(t);
  index(indexRow(A,'test'));
  const file=rollout(name(A),page());
  const storage=path.join(path.dirname(home),'db-storage');
  fs.mkdirSync(storage);
  const link=path.join(home,'sqlite');
  junction(t,storage,link);
  const resolve=createBindingResolver({env:{CODEX_HOME:home}});
  assert.equal(resolve(signal('test'))?.file,file);
  const seed = {sessionId:name(A),nativeSessionId:A};
  const {proof}=createPinnedBindingResolver({env:{CODEX_HOME:home}}).resolveWithReason({lock:seed});
  if(fs.lstatSync(link).isSymbolicLink())fs.unlinkSync(link);
  t.mock.restoreAll();
  assert.equal(resolve(signal('test')),null);
  assert.equal(createBindingResolver({env:{CODEX_HOME:home}})({lock:{...seed,scope:'session',proof}}),null);
});

test('a ticket issued before the first worker pins the original session directories', t => {
  const {home,index,rollout}=fixture(t);
  index(indexRow(A,'ticket'));
  rollout(name(A),page());
  const options={env:{CODEX_HOME:home}};
  const file={sessionId:name(A),nativeSessionId:A};
  const { proof }=createPinnedBindingResolver(options).resolveWithReason({lock:file});
  const other=path.join(path.dirname(home),'replacement-dir');
  const link=path.join(home,'sessions');
  fs.renameSync(link,other);
  junction(t,other,link);
  assert.equal(createBindingResolver(options)({lock:{...file,scope:'session',proof}}),null);
});

test('a new fork with no local turn inherits its verified parent meter even when locked', t => {
  const {home,rollout,index}=fixture(t);
  const text=page({id:B,session_id:B})+question('past')+JSON.stringify({type:'event_msg',payload:{
    type:'token_count',info:{model_context_window:100,last_token_usage:{total_tokens:60}}
  }})+'\n';
  index(indexRow(A,'fork'));
  rollout(name(B),text);
  rollout(name(A),page({forked_from_id:B,forked_from_ordinal_exclusive:3,history_base:from(B,text,3)}));
  const source=createPinnedBindingResolver({env:{CODEX_HOME:home}});
  const file={sessionId:name(A),nativeSessionId:A};
  const {proof}=source.resolveWithReason({lock:file});
  const pin=source.resolve({lock:{...file,scope:'session',proof}});
  assert.deepEqual(pin.prefixes,source.resolve(signal('fork')).prefixes);
  const inherited = require('../../src/electron/contextBar/analyzer').createContextAnalyzer({count:s=>s.length}).analyze(pin);
  assert.equal(inherited.context.contextTokens,60);
  assert.equal(inherited.meterStatus,'inherited');
});

test('ignores injected roots and a junction substituted after a previously valid mapping', t => {
  const { home, index, rollout } = fixture(t);
  const outside = path.join(path.dirname(home), 'outside');
  const resolve = createBindingResolver({ env: { CODEX_HOME: home } });
  index(indexRow(A, 'title'));
  const request = { ...signal('title'), customScanPaths: { codex: [outside] }, file: 'outside' };
  const file = rollout(A, meta(A));
  assert.equal(resolve(request).file, file);
  fs.renameSync(path.join(home, 'sessions'), outside);
  junction(t, outside, path.join(home, 'sessions'));
  assert.equal(resolve(request), null);
  assert.equal(resolve({ lock: { sessionId: A, nativeSessionId: A } }), null);
});

test('pins preconfigured local session junctions, invalidating even if their replacement has a matching ID', t => {
  const { home, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const moved = path.join(path.dirname(home), 'moved');
  const file = rollout(name(A), meta(A), moved);
  const link = path.join(home, 'sessions');
  junction(t, path.join(moved, 'sessions'), link);
  const resolve = createBindingResolver({ env: { CODEX_HOME: home } });
  assert.equal(resolve(signal('title')).file, file);
  t.mock.restoreAll();
  if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link);
  rollout(name(A), meta(A));
  assert.equal(resolve(signal('title')), null);
});

test('a rewrite between header read and verification invalidates a binding', t => {
  const { resolve, index, rollout } = fixture(t);
  index(indexRow(A, 'title'));
  const file = rollout(name(A), meta(A));
  const read = fs.readSync;
  const request = signal('title');
  assert.equal(resolve(request).file, file);
  let changed = false;
  t.mock.method(fs, 'readSync', (...args) => {
    const length = read(...args);
    if (!changed) {
      changed = true;
      fs.writeFileSync(file, meta(B, 'C:\\other\\项目'));
    }
    return length;
  });
  assert.equal(resolve(request), null);
  assert.equal(resolve(request), null);
});

test('limits header and index size and accepts large metadata only with a complete first line', t => {
  const { index, rollout, resolve } = fixture(t);
  const idx = index(indexRow(A, 'title'));
  const req = signal('title');
  const file = rollout(A, ' '.repeat(50000) + meta(A));
  assert.equal(resolve(req).file, file);
  fs.writeFileSync(file, meta(A).trimEnd());
  assert.equal(resolve(req), null);
  fs.writeFileSync(file, ' '.repeat(8 * 1024 * 1024) + meta(A));
  assert.equal(resolve(req), null);
  fs.writeFileSync(file, meta(A));
  fs.truncateSync(idx, 16 * 1024 * 1024 + 1);
  assert.equal(resolve(req), null);
  assert.equal(resolve({ lock: { sessionId: A, nativeSessionId: A } }).file, file);
});

test('manual lock declines duplicate verified files across inherited homes', t => {
  const { home, extra, rollout } = fixture(t);
  const resolve = createBindingResolver({ env: { CODEX_HOME: home, TOKSCALE_EXTRA_DIRS: 'codex:' + extra } });
  const req = { lock: { sessionId: name(A), nativeSessionId: A } };
  const file = rollout(name(A), meta(A), extra);
  assert.equal(resolve(req).file, file);
  rollout(name(A), meta(A));
  assert.equal(resolve(req), null);
});

test('a changed index during verification cannot seed the next cached lookup', t => {
  const { index, rollout, resolve } = fixture(t);
  const idx = index(indexRow(A, 'title'));
  const file = rollout(name(A), meta(A));
  const open = fs.openSync;
  let changed = false;
  t.mock.method(fs, 'openSync', (...args) => {
    if (args[0] === file && !changed) {
      changed = true;
      fs.appendFileSync(idx, indexRow(A, 'renamed'));
    }
    return open(...args);
  });
  assert.equal(resolve(signal('title')), null);
  assert.equal(resolve(signal('title')), null);
  assert.equal(resolve(signal('renamed')).file, file);
});
