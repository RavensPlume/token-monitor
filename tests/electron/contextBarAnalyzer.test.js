'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createContextAnalyzer } = require('../../src/electron/contextBar/analyzer');

const nativeSessionId = '00000000-0000-4000-8000-000000000001';
const timestamp = '2026-12-11T09:10:11Z';
const row = (type, payload) => ({ type, timestamp, payload });
const meta = (props = {}) => row('session_meta', { id: nativeSessionId, ...props });
const item = payload => row('response_item', payload);
const event = (type, props = {}) => row('event_msg', { type, ...props });
const message = (role, text) => ({
  type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }]
});
const user = text => item(message('user', text));
const replacement = history => row('compacted', { replacement_history: history });
const lines = records => records.map(r => JSON.stringify(r) + '\n').join('');
const length = text => text.length; // Deterministic mock unit for replay tests.
const noMetrics = { tokPerSec: null, sampledAt: null, cacheHitRate: null };
const at = (seconds, record) => ({ ...record, timestamp: new Date(Date.parse(timestamp) + seconds * 1000).toISOString() });
const usage = { input_tokens: 100, cached_input_tokens: 75, cache_write_input_tokens: 0,
  output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 };
const accounting = (counters = usage) => row('token_usage_record', { usage: counters, request_id: 'private' });
const tokens = (counters = usage) => event('token_count', { info: {
  last_token_usage: counters, total_token_usage: { input_tokens: 1000, cached_input_tokens: 10, output_tokens: 150 }
} });

function fixture(t, records, count = length) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'composition-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hit = { file: path.join(dir, 'synthetic.jsonl'), nativeSessionId };
  const analyzer = createContextAnalyzer({ count });
  const read = () => analyzer.analyze(hit);
  const write = rows => fs.writeFileSync(hit.file, lines(rows));
  const append = rows => fs.appendFileSync(hit.file, lines(rows));
  write(records);
  return { hit, read, write, append, analyzer };
}

test('session work adds recorded milliseconds once per completed turn and ignores idle time and aborts', t => {
  const done = (turn_id, duration_ms) => event('task_complete', { turn_id, duration_ms });
  const { read, append, write } = fixture(t, [meta(), event('task_started'), user('q')]);
  assert.equal(read().activity.workMs, null);
  append([done('turn-one', 187600), at(7500, event('task_started')), at(7510, event('turn_aborted'))]);
  assert.equal(read().activity.workMs, 187600);
  append([done('turn-two', 22400), done('turn-one', 187600), event('task_started')]);
  assert.equal(read().activity.workMs, 210000);
  assert.equal(read().activity.partialTime, false);
  assert.ok(!JSON.stringify(read()).includes('turn-one'));
  append([done('legacy', undefined), done('broken', -5), done('bad', '10000')]);
  assert.equal(read().activity.workMs, 210000);
  assert.equal(read().activity.partialTime, true);
  write([meta(),done('new',0)]);
  assert.equal(read().activity.workMs,0);
});

test('counts actual compactions, ignoring triggers, attempts, mirrored notices and nested summaries', t => {
  const notice = event('context_compacted');
  const compacted = replacement([message('assistant','short')]);
  const {read, append, hit} = fixture(t,[meta(),event('task_started'),item({type:'compaction_trigger'}),
    event('compaction_failed'),event('context_compacted',{status:'failed'})]);
  assert.equal(read().activity.compactions,0);
  append([compacted,event('token_count'),notice,notice]);
  assert.equal(read().activity.compactions,1);
  append([row('compacted',{message:'opaque'}),notice,event('task_complete',{turn_id:'one',duration_ms:3500})]);
  assert.equal(read().activity.compactions,2);
  append([event('task_started'),notice,compacted,event('turn_aborted')]);
  assert.equal(read().activity.compactions,3);
  append([event('task_started'),notice,event('task_complete',{turn_id:'two',duration_ms:3000})]);
  assert.equal(read().activity.compactions,4);
  assert.equal(read().activity.workMs,6500);
  fs.appendFileSync(hit.file, JSON.stringify(compacted));
  assert.equal(read().activity.compactions,5);
  fs.appendFileSync(hit.file,'\n');
  assert.equal(read().activity.compactions,5);
  assert.equal(read().activity.workMs,6500);
});

test('a repeated compact ID or non-durable trigger cannot inflate the compaction warning', t => {
  const one = row('compacted',{compaction_id:'same',replacement_history:[message('user','short')]});
  const failed = row('compacted',{status:'failed'});
  const {read,append} = fixture(t,[meta(),one,event('task_started'),one,failed,item({type:'compaction'})]);
  assert.equal(read().activity.compactions,1);
  append([row('compacted',{compaction_id:'next'}),event('context_compacted')]);
  assert.equal(read().activity.compactions,2);
});

test('late notices cannot reach the threshold and distinct operations never cancel each other', t => {
  const job = compaction_id => row('compacted',{compaction_id,message:'opaque'});
  const note = compaction_id => event('context_compacted',{compaction_id});
  const {read,append,write}=fixture(t,[meta(),job('a'),job('b'),event('task_started'),note('b')]);
  assert.equal(read().activity.compactions,2);
  append([note('c'),job('d')]);
  assert.equal(read().activity.compactions,4);
  append([job('c'),note('d'),note('a')]);
  assert.equal(read().activity.compactions,4);
  write([meta(),note('first'),job('first'),job(undefined),note('second')]);
  assert.equal(read().activity.compactions,2);
});

test('lazy offline tokenizer counts multilingual text, code and literal specials', t => {
  const encoding = require.resolve('gpt-tokenizer/encoding/o200k_base');
  const samples = ['你好', 'Hello world', 'const a = 1;', '<|endoftext|>', 'a'.repeat(8192) + '🤖'];
  const { read } = fixture(t, [meta(), ...samples.map(user)], null);
  assert.equal(require.cache[encoding], undefined);
  const result = read();
  assert.equal(result.status, 'estimated');
  const { encode } = require(encoding);
  const expected = samples.map(s => encode(s, { disallowedSpecial: new Set() }).length);
  assert.deepEqual(expected.slice(0, 3), [1, 2, 6]);
  assert.equal(result.counts.user, expected.reduce((sum, n) => sum + n, 0));
});

test('computes five shares from visible text, keeps official usage separate, discloses no text', t => {
  const secret = 'private-synthetic-string';
  const { read } = fixture(t, [
    meta({ base_instructions: { text: 'base' }, title: secret }),
    item(message('system', 'base')),
    item(message('developer', 'dev')),
    item({ type: 'message', role: 'user',
      content: ['rule', 'ask'].map(text => ({ type: 'input_text', text })),
      internal_chat_message_metadata_passthrough: { content_item_kinds: ['agents_md.instructions', 'user.text'] } }),
    event('user_message', { message: 'ask' }),
    item({ type: 'function_call', arguments: '{}', name: 'fn' }),
    item({ type: 'custom_tool_call', input: 'patch' }),
    item({ type: 'function_call_output', output: 'ok' }),
    item({ type: 'custom_tool_call_output', output: [{ type: 'input_text', text: 'new' }, { type: 'text', text: 'data' }] }),
    item(message('assistant', 'reply')),
    event('agent_message', { message: 'reply' }),
    event('token_count', { info: { total_token_usage: { total_tokens: 1234567 },
      last_token_usage: { total_tokens: 234 }, model_context_window: 500 } }),
    event('token_count', { info: { total_token_usage: { total_tokens: 999999 } } })
  ]);
  const counts = { user: 3, assistant: 5, toolCall: 7, toolOutput: 9, instructions: 11 };
  assert.deepEqual(read(), {
    status: 'estimated', scope: 'session', reasons: [], updatedAt: Date.parse(timestamp),
    measuredAt: Date.parse(timestamp), meterStatus: 'current',
    activity: { workMs: null, partialTime: false, compactions: 0, partialCount: false },
    metrics: noMetrics,
    context: { contextTokens: 234, contextWindow: 500 }, counts, total: 35,
    shares: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, n / 35]))
  });
});

test('a control event cannot refresh a previous measurement and model switches require a fresh reading', t => {
  const meter = event('token_count',{info:{last_token_usage:usage,model_context_window:130}});
  const {read,append}=fixture(t,[meta(),row('turn_context',{model:'old'}),user('hello'),meter]);
  append([at(30,event('task_started')),at(31,user('steer')),at(35,event('turn_aborted'))]);
  const stopped=read();
  assert.equal(stopped.updatedAt,Date.parse(timestamp)+35000);
  assert.equal(stopped.measuredAt,Date.parse(timestamp));
  assert.equal(stopped.meterStatus,'previous');
  append([at(40,row('turn_context',{model:'new'}))]);
  assert.equal(read().context,null);
  assert.equal(read().measuredAt,null);
  append([at(45,event('token_count',{info:{last_token_usage:usage,model_context_window:240}}))]);
  assert.equal(read().context.contextWindow,240);
  assert.equal(read().meterStatus,'current');
  append([at(50,row('compacted',{message:'opaque'}))]);
  assert.equal(read().context,null);
  append([at(52,meter)]);
  assert.equal(read().scope,'unknown');
  assert.equal(read().measuredAt,Date.parse(timestamp)+52000);
  assert.equal(read().context.contextTokens,120);
});

test('limit refreshes cannot renew the age of an earlier request or revive an old model', t => {
  const meter = event('token_count',{info:{last_token_usage:usage,total_token_usage:usage,model_context_window:200}});
  const refresh = event('token_count',{...meter.payload,rate_limits:{primary:{used_percent:6}}});
  const {read,append}=fixture(t,[meta(),row('turn_context',{model:'old'}),user('q'),meter]);
  append([at(40,event('turn_aborted')),at(50,refresh)]);
  assert.equal(read().meterStatus,'previous');
  assert.equal(read().measuredAt,Date.parse(timestamp));
  append([at(60,row('turn_context',{model:'new'})),at(65,refresh)]);
  assert.equal(read().context,null);
  append([at(66,event('token_count',{info:{...meter.payload.info,model_context_window:240,
    total_token_usage:{...usage,total_tokens:240}}}))]);
  assert.equal(read().meterStatus,'current');
  assert.equal(read().measuredAt,Date.parse(timestamp)+66000);
});

test('a legacy limits repeat is not a fresh meter for a different model capacity',t=>{
  const info={last_token_usage:usage,model_context_window:130};
  const repeat=event('token_count',{info,rate_limits:{primary:{used_percent:1}}});
  const {read,append}=fixture(t,[meta(),user('q'),event('token_count',{info}),at(5,event('turn_aborted'))]);
  append([at(6,accounting({...usage,total_tokens:300})),at(7,repeat)]);
  assert.equal(read().meterStatus,'previous');
  assert.equal(read().measuredAt,Date.parse(timestamp));
  append([at(10,row('turn_context',{model:'new',model_context_window:240})),at(11,repeat)]);
  assert.equal(read().context,null);
  append([at(12,event('token_count',{info:{...info,model_context_window:240}}))]);
  assert.equal(read().meterStatus,'current');
  assert.equal(read().context.contextWindow,240);
});

test('a rollback and compaction release the previous model capacity',t=>{
  const snap=n=>event('token_count',{info:{last_token_usage:{total_tokens:n},model_context_window:100}});
  const {read,append}=fixture(t,[meta(),row('turn_context',{model:'new',model_context_window:200}),
    user('q'),event('thread_rolled_back',{num_turns:1}),snap(25)]);
  assert.equal(read().context?.contextTokens,25);
  append([row('turn_context',{model:'other',model_context_window:200}),row('compacted',{message:'opaque'}),snap(57)]);
  assert.equal(read().context?.contextTokens,57);
  append([replacement([message('user','summary')]),snap(15)]);
  assert.equal(read().context?.contextTokens,15);
});

test('a late replay of the same receipt cannot make an aborted high reading current again', t => {
  const meter=event('token_count',{info:{last_token_usage:usage,total_token_usage:usage,model_context_window:130},
    rate_limits:{primary:{used_percent:1}}});
  const {read,append}=fixture(t,[meta(),user('q'),at(1,accounting()),at(2,meter),at(3,event('turn_aborted'))]);
  append([at(50,accounting()),at(51,meter)]);
  assert.equal(read().meterStatus,'previous');
  assert.equal(read().measuredAt,Date.parse(timestamp)+2000);
  const bare = event('token_count',{info:meter.payload.info});
  append([at(52,accounting()),at(53,bare)]);
  assert.equal(read().meterStatus,'previous');
  assert.equal(read().measuredAt,Date.parse(timestamp)+2000);
  append([at(54, row('token_usage_record',{request_id:'distinct',usage})),at(55,bare)]);
  assert.equal(read().meterStatus,'current');
  assert.equal(read().measuredAt,Date.parse(timestamp)+55000);
});

test('matches per-request accounting before a slow tool finishes, resuming incrementally from the last result', t => {
  const { read, append, hit } = fixture(t, [
    meta(), event('task_started'), at(1, user('q')), at(2, item({ type: 'custom_tool_call', input: 'run' })),
    at(3, accounting())
  ]);
  assert.deepEqual(read().metrics, noMetrics);
  assert.equal(read().status, 'estimated');
  append([at(15, item({ type: 'custom_tool_call_output', output: 'ok' })), at(15.01, tokens())]);
  const first = { tokPerSec: 10, sampledAt: Date.parse(timestamp) + 3000, cacheHitRate: 0.75 };
  assert.deepEqual(read().metrics, first);
  assert.equal(read().total, 6);
  assert.ok(!JSON.stringify(read()).includes('private'));
  append([at(15.1, tokens())]); // Repeated usage cannot renew the sample.
  assert.deepEqual(read().metrics, first);
  const next = { ...usage, input_tokens: 200, cached_input_tokens: 0, total_tokens: 220 };
  append([at(16, item({ type: 'reasoning' })), at(17, item({ type: 'function_call_output', output: 'async' })),
    at(18, item(message('assistant', 'a'))), at(19, accounting(next)), at(19, tokens(next))]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 19000, cacheHitRate: 0 });
  assert.deepEqual(read(), createContextAnalyzer({ count: length }).analyze(hit));
});

test('legacy timing needs a response boundary and ignores time waiting for a local tool', t => {
  const { read, append } = fixture(t, [meta(), event('task_started'),
    at(2, item({ type: 'function_call', arguments: '{}' })),
    at(10, item({ type: 'function_call_output', output: 'done' })), at(10, tokens())]);
  assert.deepEqual(read().metrics, { tokPerSec: 10, sampledAt: Date.parse(timestamp) + 2000, cacheHitRate: 0.75 });
  append([at(14, item(message('assistant', 'a'))), at(15, tokens()), at(15, event('task_complete'))]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 14000, cacheHitRate: 0.75 });
  append([at(20, event('user_message')), at(21, event('agent_message', { message: 'reply' })),
    at(22, item({ type: 'function_call_output', output: 'async' })), at(24, accounting()), at(24, tokens())]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 24000, cacheHitRate: 0.75 });
});

test('empty assistant completions need reasoning and a positive output count for timing', t => {
  const { read, write } = fixture(t, []);
  for (const [counters, expected] of [
    [{ ...usage, reasoning_output_tokens: 0 }, null],
    [{ ...usage, reasoning_output_tokens: 0, output_tokens: 0, total_tokens: 100 }, null],
    [usage, 10]
  ]) {
    write([meta(), user('q'), at(1, item(message('assistant', ''))), at(2, accounting(counters)), at(2, tokens(counters))]);
    assert.equal(read().metrics.tokPerSec, expected);
  }
});

test('invalid timing or mismatched accounting cannot create a rate; cache counts remain independent', t => {
  const reply = at(1, item(message('assistant', 'a')));
  const { read, write } = fixture(t, []);
  for (const rows of [
    [user('q')], [reply, at(2, accounting())], [user('q'), reply, at(2, accounting({ ...usage, cached_input_tokens: 70 }))],
    [user('q'), reply, at(2, accounting({ ...usage, output_tokens: 10 }))],
    [user('q'), reply, accounting()], [user('q'), reply, { ...accounting(), timestamp: 'invalid' }],
    [user('q'), reply, at(5, accounting())], [user('q'), event('turn_aborted'), reply, at(2, accounting())]
  ]) {
    write([meta(), ...rows, at(3, tokens())]);
    assert.deepEqual(read().metrics, { ...noMetrics, cacheHitRate: 0.75 });
  }
});

test('empty replies and unmatched receipts keep the last valid rate without renewing it or freezing cache', t => {
  const { read, append, hit } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens())]);
  const first = { tokPerSec: 10, sampledAt: Date.parse(timestamp) + 2000, cacheHitRate: 0.75 };
  assert.deepEqual(read().metrics, first);
  const empty = { ...usage, cached_input_tokens: 25, reasoning_output_tokens: 0 };
  append([at(3, user('next')), at(40, item(message('assistant', ''))),
    at(41, accounting(empty)), at(42, tokens(empty))]);
  assert.deepEqual(read().metrics, { ...first, cacheHitRate: 0.25 });
  append([at(43, user('retry')), at(44, accounting(empty)), at(45, tokens())]);
  assert.deepEqual(read().metrics, first);
  append([at(46, user('ok')), at(50, item(message('assistant', 'a'))), at(51, tokens())]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 50000, cacheHitRate: 0.75 });
  assert.deepEqual(read().metrics, createContextAnalyzer({ count: length }).analyze(hit).metrics);
});

test('a late previous item cannot freeze the next start before a slow tool returns', t => {
  const { read, append } = fixture(t, [meta(), user('q'), at(1, item({ type: 'function_call' })),
    at(2, tokens()), at(2.08, item(message('assistant', 'late')))]);
  const next = { ...usage, cached_input_tokens: 50 };
  append([at(15, item({ type: 'function_call_output', output: 'done' })),
    at(17, item(message('assistant', 'a'))), at(19, accounting(next)), at(20, tokens(next))]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 19000, cacheHitRate: 0.5 });
});

test('consecutive model requests use the previous count until an explicit new turn supersedes it', t => {
  const { read, append } = fixture(t, [meta(), user('q'), at(1, item(message('assistant', 'a'))), at(2, tokens())]);
  append([at(6, item(message('assistant', 'b'))), at(7, tokens({ ...usage, cached_input_tokens: 0 }))]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 6000, cacheHitRate: 0 });
  append([at(7.01, row('turn_context', {})), at(7.06, item({ type: 'function_call' })),
    at(9, item({ type: 'function_call_output', output: 'done' })), at(9, tokens())]);
  assert.equal(read().metrics.tokPerSec, 400);
});

test('content evidence without a timestamp distinguishes tools and old messages from explicit empty replies', t => {
  const plain = { ...usage, reasoning_output_tokens: 0 };
  const { read, write } = fixture(t, []);
  for (const [output, expected] of [
    [[{ type: 'response_item', payload: { type: 'function_call' } }], 10],
    [[item({ type: 'message', role: 'assistant' })], 10],
    [[{ type: 'response_item', payload: message('assistant', '') }], null]
  ]) {
    write([meta(), user('q'), ...output, at(2, accounting(plain)), at(3, tokens(plain))]);
    assert.equal(read().metrics.tokPerSec, expected);
  }
});

test('replaying a receipt with current capacity never renews the speed or steals the next tool boundary', t => {
  const meter = event('token_count', { info: { ...tokens().payload.info, model_context_window: 200 } });
  const { read, append } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, meter)]);
  assert.equal(read().meterStatus, 'current');
  append([at(20, accounting()), at(21, meter)]);
  assert.equal(read().metrics.sampledAt, Date.parse(timestamp) + 2000);
  assert.equal(read().measuredAt, Date.parse(timestamp) + 2000);
  append([at(30, item({ type: 'function_call_output', output: 'done' })),
    at(32, item(message('assistant', 'ok'))), at(33, tokens({ ...usage, cached_input_tokens: 0 }))]);
  assert.equal(read().metrics.tokPerSec, 10);
});

test('a delayed old turn cannot revive a high context warning, change cache or move the next start', t => {
  const meter = last => event('token_count', { info: { last_token_usage: last, model_context_window: 200 } });
  const high = { ...usage, input_tokens: 160, cached_input_tokens: 40, total_tokens: 180 };
  const { read, append, hit } = fixture(t, [meta(), at(10, user('newer')), at(12, accounting()), at(13, meter(usage))]);
  append([at(1, user('old')), at(2, item(message('assistant', 'delayed'))), at(3, meter(high))]);
  const current = read();
  assert.deepEqual(current.metrics, { tokPerSec: 10, sampledAt: Date.parse(timestamp) + 12000, cacheHitRate: 0.75 });
  assert.equal(current.context.contextTokens, 120);
  assert.equal(current.context.contextWindow, 200);
  assert.equal(current.meterStatus, 'current');
  assert.equal(current.measuredAt, Date.parse(timestamp) + 13000);
  assert.equal(current.updatedAt, Date.parse(timestamp) + 13000);
  append([at(15, item(message('assistant', 'next'))), at(16, meter(high))]);
  assert.equal(read().metrics.tokPerSec, 10);
  assert.deepEqual(read(), createContextAnalyzer({ count: length }).analyze(hit));
});

test('cache stays chronological without a window size, but equal-clock and later counts are eligible', t => {
  const changed = tokens({ ...usage, cached_input_tokens: 0 });
  const { read, append } = fixture(t, [meta(), at(10, tokens()), at(5, changed)]);
  assert.equal(read().metrics.cacheHitRate, 0.75);
  append([at(10, changed)]);
  assert.equal(read().metrics.cacheHitRate, 0);
  append([at(11, tokens())]);
  assert.equal(read().metrics.cacheHitRate, 0.75);
});

test('a valid short model item inside the old flush window is confirmed by a new usage snapshot', t => {
  const fast = { ...usage, output_tokens: 2, reasoning_output_tokens: 0, total_tokens: 102 };
  const { read, append } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens())]);
  append([at(2.05, item(message('assistant', 'ok')))]);
  assert.equal(read().metrics.tokPerSec, 10);
  append([at(2.09, tokens(fast))]);
  assert.deepEqual(read().metrics, { tokPerSec: 40, sampledAt: Date.parse(timestamp) + 2050, cacheHitRate: 0.75 });
});

test('fast empty output retains its content evidence when a new receipt arrives', t => {
  const empty = { ...usage, output_tokens: 1, reasoning_output_tokens: 0, total_tokens: 101, cached_input_tokens: 50 };
  const { read } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()),
    at(2.03, item(message('assistant', ''))), at(2.08, row('token_usage_record', { request_id: 'fast', usage: empty })),
    at(2.09, tokens(empty))]);
  assert.deepEqual(read().metrics, { tokPerSec: 10, sampledAt: Date.parse(timestamp) + 2000, cacheHitRate: 0.5 });
});

test('a completed tool establishes a fresh boundary for fast replies with equal token amounts', t => {
  const { read } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()),
    at(2.02, item({ type: 'function_call_output', output: 'ok' })),
    at(2.07, item(message('assistant', 'yes'))), at(2.08, tokens())]);
  assert.equal(read().metrics.tokPerSec, 400);
});

test('an early item followed by a quota echo cannot refresh the previous sample', t => {
  const limit = event('token_count', { ...tokens().payload, rate_limits: { primary: { used_percent: 4 } } });
  const { read } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()),
    at(2.04, item(message('assistant', 'late'))), at(2.09, limit)]);
  assert.equal(read().metrics.sampledAt, Date.parse(timestamp) + 2000);
});

test('a confirmed fast legacy tool ends at model output, not at the delayed usage count', t => {
  const fast = { ...usage, output_tokens: 2, total_tokens: 102, reasoning_output_tokens: 0 };
  const { read, append } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()),
    at(2.05, item({ type: 'function_call', arguments: '{}' })),
    at(15, item({ type: 'function_call_output', output: 'done' })), at(15.01, tokens(fast))]);
  assert.equal(read().metrics.tokPerSec, 40);
  append([at(19, item(message('assistant', 'ok'))), at(20, tokens())]);
  assert.equal(read().metrics.tokPerSec, 5);
});

test('a repeated snapshot cannot turn a late item into the start of a new request', t => {
  const { read, append } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()),
    at(2.05, item(message('assistant', 'late'))), at(2.08, tokens())]);
  assert.equal(read().metrics.tokPerSec, 10);
  append([at(12, item({ type: 'custom_tool_call_output', output: 'done' })),
    at(14, accounting({ ...usage, output_tokens: 10, total_tokens: 110 })),
    at(15, tokens({ ...usage, output_tokens: 10, total_tokens: 110 }))]);
  assert.equal(read().metrics.tokPerSec, 5);
});

test('missing totals do not renew a replayed receipt or discard distinct equal-usage requests', t => {
  const partial = { ...usage, total_tokens: undefined };
  const billed = id => row('token_usage_record', { request_id: id, usage: partial });
  const { read, append, hit } = fixture(t, [meta(), user('q'), at(2, billed('one')), at(2, tokens(partial))]);
  const first = { tokPerSec: 10, sampledAt: Date.parse(timestamp) + 2000, cacheHitRate: 0.75 };
  assert.deepEqual(read().metrics, first);
  append([at(10, billed('one')), at(11, tokens(partial))]);
  assert.deepEqual(read().metrics, first);
  append([at(12, user('next')), at(16, billed('two')), at(17, tokens(partial))]);
  const second = { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 16000, cacheHitRate: 0.75 };
  assert.deepEqual(read().metrics, second);
  append([at(25, billed('one')), at(26, tokens(partial))]);
  assert.deepEqual(read().metrics, second);
  assert.deepEqual(read(), createContextAnalyzer({ count: length }).analyze(hit));
});

test('quota metadata cannot suppress a new receipt with identical partial counts', t => {
  const partial = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 75 };
  const count = event('token_count', { info: { lastTokenUsage: partial }, rateLimits: { primary: {} } });
  const billed = id => row('token_usage_record', { requestId: id, usage: partial });
  const { read, append } = fixture(t, [meta(), user('q'), at(2, billed('a')), at(2, count),
    at(5, user('new')), at(9, billed('b')), at(9, count)]);
  assert.equal(read().metrics.tokPerSec, 5);
  append([at(20, count)]);
  assert.equal(read().metrics.sampledAt, Date.parse(timestamp) + 9000);
});

test('a replay retains its original clock even when its paired count is flushed much later', t => {
  const next = { ...usage, cached_input_tokens: 0 };
  const { read, append } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()),
    at(3, user('next')), at(7, row('token_usage_record', { request_id: 'two', usage: next })), at(7, tokens(next))]);
  append([at(2, accounting()), at(10, tokens())]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 7000, cacheHitRate: 0 });
});

test('a replay between a new receipt and its count does not displace the pending request', t => {
  const next = { ...usage, cached_input_tokens: 0 };
  const { read } = fixture(t, [meta(), user('q'), at(2, accounting()), at(2, tokens()), at(3, user('next')),
    at(7, row('token_usage_record', { request_id: 'two', usage: next })),
    at(8, accounting()), at(9, tokens()), at(10, tokens(next))]);
  assert.deepEqual(read().metrics, { tokPerSec: 5, sampledAt: Date.parse(timestamp) + 7000, cacheHitRate: 0 });
});

test('an undated counter cannot displace a dated reading, but an undated-only log still shows usage', t => {
  const undated = { ...tokens({ ...usage, cached_input_tokens: 0 }), timestamp: 'invalid' };
  const { read, append } = fixture(t, [meta(), undated]);
  assert.equal(read().metrics.cacheHitRate, 0);
  append([at(5, tokens()), undated]);
  assert.equal(read().metrics.cacheHitRate, 0.75);
});

test('out-of-order tool completions keep the latest start even with a second async result', t => {
  const result = item({ type: 'custom_tool_call_output', output: 'done' });
  const { read } = fixture(t, [meta(), user('q'), at(2, item({ type: 'custom_tool_call' })),
    at(6, result), at(3, result), at(7, tokens()), at(10, item(message('assistant', 'ok'))), at(11, tokens())]);
  assert.equal(read().metrics.tokPerSec, 5);
});

test('cache ratio uses only valid last-request counters; history changes discard samples', t => {
  const { read, append } = fixture(t, [meta(), user('q'), at(1, item(message('assistant', 'a'))), at(1, tokens())]);
  assert.equal(read().metrics.tokPerSec, 20);
  append([event('thread_rolled_back', { num_turns: 1 })]);
  assert.deepEqual(read().metrics, noMetrics);
  append([event('token_count', { info: { lastTokenUsage: { inputTokens: 5, cachedInputTokens: 5 } } })]);
  assert.deepEqual(read().metrics, { ...noMetrics, cacheHitRate: 1 });
  for (const patch of [{ cached_input_tokens: undefined }, { cached_input_tokens: -1 }, { cached_input_tokens: null },
    { cached_input_tokens: 101 }, { cached_input_tokens: 3.5 }, { input_tokens: 0 }, { input_tokens: '100' }]) {
    append([tokens(), tokens({ ...usage, ...patch })]);
    assert.deepEqual(read().metrics, noMetrics);
  }
  append([tokens(), replacement([message('user', 'summary')]), event('context_compacted')]);
  assert.deepEqual(read().metrics, noMetrics);
});

test('excludes unknown, image, audio and private content without tokenizing it', t => {
  const privateText = 'secret';
  const seen = [];
  const { read } = fixture(t, [
    meta(), user('ask'),
    item({ type: 'reasoning', content: privateText, encrypted_content: privateText, summary: privateText }),
    item({ type: 'agent_message', content: [{ type: 'encrypted_content', encrypted_content: privateText }] }),
    item({ type: 'function_call_output', output: [
      { type: 'input_text', text: 'result' }, { type: 'input_image', image_url: privateText },
      { type: 'input_audio', audio_url: privateText }, { type: 'new', text: privateText }
    ] }),
    item({ type: 'unrecognized', content: privateText }),
    item({ type: 'configuration_update', reasoning: privateText }),
    item({ type: 'additional_tools', tools: [{ name: privateText }] })
  ], text => { seen.push(text); return text.length; });
  const result = read();
  assert.equal(result.status, 'partial');
  assert.deepEqual(seen, ['ask', 'result']);
  assert.equal(result.total, 9);
  assert.equal(result.shares.instructions, 0);
  for (const reason of ['image', 'reasoning', 'unknown']) assert.ok(result.reasons.includes(reason));
  assert.ok(!JSON.stringify(result).includes(privateText));
});

test('agent_message and ordinary response echoes pair once per turn in either order', t => {
  const agent = item({ type: 'agent_message', content: [{ type: 'input_text', text: 'hi' }] });
  const reply = item(message('assistant', 'hi'));
  const { read } = fixture(t, [meta(), user('1'), agent, reply, reply, user('2'), reply, agent, user('3'), agent]);
  assert.equal(read().counts.assistant, 8);
});

test('a new request without capacity cannot reuse the prior window reading', t => {
  const { read, append } = fixture(t, [meta(), user('ask'), event('token_count', { info: {
    last_token_usage: { total_tokens: 55 }, model_context_window: 100
  } })]);
  assert.equal(read().context.contextTokens, 55);
  append([event('token_count', { info: { total_token_usage: { total_tokens: 8000 } } })]);
  assert.equal(read().context.contextTokens, 55);
  append([event('token_count', { info: {
    last_token_usage: { input_tokens: 80, cached_input_tokens: 20, total_tokens: 85 }
  } })]);
  assert.equal(read().context, null);
  assert.equal(read().metrics.cacheHitRate, 0.25);
});

test('new chat has no shares, ignores event copies and cumulative usage', t => {
  const { read } = fixture(t, [meta(), event('user_message', { message: 'hello' }),
    event('token_count', { info: { total_token_usage: { total_tokens: 55 }, model_context_window: 100 } })]);
  assert.equal(read().status, 'unavailable');
  for (const key of ['counts', 'shares', 'total', 'context']) assert.equal(read()[key], null);
});

test('replacement history supersedes earlier text and opaque summaries never revive it', t => {
  const { read, append } = fixture(t, [meta(), user('old'), item({ type: 'reasoning' }),
    event('token_count', { info: { lastTokenUsage: { totalTokens: '78' }, contextWindow: '100' } })]);
  assert.equal(read().context.contextTokens, 78);
  append([replacement([message('assistant', 'summary')]), event('context_compacted'), user('q')]);
  assert.equal(read().total, 8);
  assert.equal(read().scope, 'replacement');
  assert.equal(read().status, 'estimated');
  assert.equal(read().context, null);
  for (const history of [null, [], [null], [message('user', 'ok'), {}]]) {
    append([replacement(history), user('new')]);
    assert.equal(read().status, 'unavailable');
    assert.equal(read().scope, 'unknown');
    assert.equal(read().counts, null);
  }
  append([replacement([{ type: 'compaction', encrypted_content: 'opaque' }, message('user', 'valid')])]);
  assert.equal(read().status, 'partial');
  assert.equal(read().total, 5);
  append([item({ type: 'context_compaction' })]);
  assert.equal(read().total, null);
  append([replacement([message('user', 'a')]), user('more'), event('context_compacted')]);
  assert.equal(read().total, null);
});

test('rollback drops entire turns and reasons, fails closed beyond known history', t => {
  const { read, append } = fixture(t, [meta(), user('one'), item(message('assistant', 'a')),
    event('task_started'), item(message('developer', 'injected')), user('two'),
    item({ type: 'reasoning' }), item(message('assistant', 'b')),
    event('thread_rolled_back', { num_turns: 1 })]);
  assert.equal(read().total, 4);
  assert.equal(read().status, 'estimated');
  append([event('thread_rolled_back', { num_turns: 2 }), user('later')]);
  assert.equal(read().status, 'unavailable');
  append([replacement([message('user', 'recovered')])]);
  assert.equal(read().total, 9);
});

test('appends split inside UTF-8, across long records and rollbacks match full replay', t => {
  let calls = 0;
  const { read, hit, append, analyzer } = fixture(t, [meta(), user('initial')], s => { calls++; return s.length; });
  const full = () => createContextAnalyzer({ count: length }).analyze(hit);
  const initial = read();
  assert.deepEqual(read(), initial);
  const split = Buffer.from(lines([user('你' + 'x'.repeat(600_000))]));
  const pos = split.indexOf('你') + 1;
  fs.appendFileSync(hit.file, split.subarray(0, pos));
  assert.deepEqual(read(), initial);
  assert.equal(calls, 1);
  fs.appendFileSync(hit.file, split.subarray(pos));
  assert.deepEqual(read(), full());
  assert.equal(calls, 2);
  for (const record of [user('3'), event('thread_rolled_back', { num_turns: 2 }),
    replacement([message('assistant', 'ok')]), item({ type: 'function_call_output', output: 'done' })]) {
    append([record]);
    assert.deepEqual(read(), full());
  }
  analyzer.clear();
  assert.deepEqual(read(), full());
});

test('a complete JSON meter at EOF is accepted once; an incomplete tail is never interpreted',t=>{
  const meter=n=>event('token_count',{info:{model_context_window:100,last_token_usage:{total_tokens:n}}});
  const {hit,read}=fixture(t,[meta(),user('one'),meter(20)]);
  assert.equal(read().context.contextTokens,20);
  const last=lines([meter(85)]).trimEnd();
  fs.appendFileSync(hit.file,last.slice(0,-2));
  assert.equal(read().context.contextTokens,20);
  fs.appendFileSync(hit.file,last.slice(-2));
  assert.equal(read().context.contextTokens,85);
  fs.appendFileSync(hit.file,'\n'+lines([user('two')]).trimEnd());
  assert.equal(read().counts.user,6);
  fs.appendFileSync(hit.file,'\n');
  assert.equal(read().counts.user,6);
});

test('rechecks identity on every open, rejects malformed headers, never reuses a rotated file', t => {
  const seen = [];
  const { read, hit, write } = fixture(t, [meta(), user('old')], s => { seen.push(s); return s.length; });
  assert.equal(read().total, 3);
  write([meta({ id: 'different' }), user('forbidden')]);
  assert.equal(read(), null);
  assert.deepEqual(seen, ['old']);
  write([user('no-header')]);
  assert.equal(read(), null);
  write([meta(), user('start')]);
  assert.equal(read().total, 5);
  fs.renameSync(hit.file, hit.file + '.old');
  write([meta(), user('replacement')]);
  assert.equal(read().total, 11);
  write([meta(), user('short')]);
  assert.equal(read().total, 5);
  write([meta(), user('regrown without a rename')]);
  assert.equal(read().total, 24);
  fs.appendFileSync(hit.file, '{oops}\n');
  assert.equal(read().status, 'unavailable');
  fs.unlinkSync(hit.file);
  assert.equal(read(), null);
});

test('base instructions alone are not a chat; suppress identical instruction echoes', t => {
  const { read, append } = fixture(t, [meta({ base_instructions: 'base' })]);
  assert.equal(read().total, null);
  append([user('ask')]);
  assert.equal(read().counts.instructions, 4);
  append([item(message('system', 'base')), item(message('developer', 'base'))]);
  assert.equal(read().counts.instructions, 4);
});

test('cannot roll back across an ambiguous user boundary', t => {
  const { read, append } = fixture(t, [meta(), user('first'), item({
    ...message('user', 'uncertain'), content_item_kinds: ['unrecognized.kind']
  }), item(message('assistant', 'reply'))]);
  assert.equal(read().status, 'partial');
  append([event('thread_rolled_back', { num_turns: 1 })]);
  assert.equal(read().scope, 'unknown');
  assert.equal(read().total, null);
});

test('malformed or missing replacements disallow subsequent text until verified recovery', t => {
  const { read, append } = fixture(t, [meta(), user('old')]);
  for (const record of [replacement([{ type: 'message', role: 'user' }]),
    event('compaction'), event('context_compacted', { replacement_history: null }),
    event('context_truncated')]) {
    append([replacement([message('assistant', 'summary')]), record, user('new')]);
    assert.equal(read().total, null);
    assert.equal(read().scope, 'unknown');
  }
});

test('oversized record invalidates prior history and resumes after a replacement', t => {
  const { read, append } = fixture(t, [meta(), user('before')]);
  append([item({ type: 'function_call_output', output: 'x'.repeat(16 * 1024 * 1024) })]);
  assert.deepEqual(read().reasons, ['limit']);
  assert.equal(read().total, null);
  append([replacement([message('user', 'after')])]);
  assert.equal(read().total, 5);
});

test('file changes during analysis never publish a stale result; append can resume', t => {
  const seen = [];
  const { hit, read, append, write } = fixture(t, [meta(), user('initial')], text => {
    seen.push(text);
    if (seen.length === 1) append([user('more')]);
    if (text === 'race') {
      fs.renameSync(hit.file, hit.file + '.old');
      write([meta({ id: 'different' }), user('forbidden')]);
    }
    return text.length;
  });
  assert.equal(read(), null);
  assert.equal(read().total, 11);
  assert.deepEqual(seen, ['initial', 'more']);
  append([user('race')]);
  assert.equal(read(), null);
  assert.equal(read(), null);
  assert.ok(!seen.includes('forbidden'));
});

test('malformed nested replacement items invalidate the full boundary until recovery', t => {
  const { read, append } = fixture(t, [meta(), user('old')]);
  for (const broken of [
    { type: 'message', role: 'user', content: [null] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 42 }] },
    { type: 'agent_message', content: [{ type: 'input_text' }] },
    { type: 'function_call_output', output: [{ text: 'missing type' }] },
    { type: 'custom_tool_call_output', output: [{ type: 'text', text: {} }] }
  ]) {
    append([replacement([message('user', 'valid'), broken]), user('new')]);
    assert.equal(read().status, 'unavailable');
    assert.equal(read().scope, 'unknown');
    assert.equal(read().total, null);
    append([replacement([message('user', 'ok')])]);
    assert.equal(read().total, 2);
  }
});

test('unknown typed and opaque replacement parts keep known text available', t => {
  const { read } = fixture(t, [meta(), replacement([
    { type: 'agent_message', content: [{ type: 'encrypted_content', encrypted_content: 'secret' }] },
    { type: 'function_call_output', output: [{ type: 'future_item', hint: 'ignore' }] },
    message('user', 'visible')
  ])]);
  assert.equal(read().status, 'partial');
  assert.equal(read().scope, 'replacement');
  assert.equal(read().total, 7);
});

test('deduplicates adjacent instruction fragments without joining across unrelated parts', t => {
  const part = text => ({ type: 'input_text', text });
  const { read, append } = fixture(t, [meta({ base_instructions: 'ab' }),
    item({ type: 'message', role: 'system', content: [part('a'), part('b')] }), user('q')]);
  assert.equal(read().counts.instructions, 2);
  append([item({ type: 'message', role: 'user', content: [part('a'), part('q'), part('b')],
    content_item_kinds: ['agents_md.instructions', 'user.text', 'permissions.instructions'] })]);
  assert.equal(read().counts.instructions, 4);
  append([item({ type: 'message', role: 'developer',
    content: [part('a'), { type: 'input_image', image_url: 'opaque' }, part('b')] })]);
  assert.equal(read().counts.instructions, 6);
});

test('explicit instructions matching the base alone are visible and survive rollback', t => {
  const { read, append } = fixture(t, [meta({ base_instructions: 'ab' })]);
  assert.equal(read().total, null);
  append([item(message('system', 'ab'))]);
  assert.equal(read().total, 2);
  append([user('q'), event('thread_rolled_back', { num_turns: 1 })]);
  assert.equal(read().total, 2);
});

test('rollback removes missing flags belonging to the rolled-back user message', t => {
  const { read, append } = fixture(t, [meta(), user('one')]);
  const initial = read();
  for (const flag of [{ truncated: true }, { encrypted_content: 'opaque' }]) {
    append([item({ ...message('user', 'two'), ...flag })]);
    assert.equal(read().status, 'partial');
    append([event('thread_rolled_back', { num_turns: 1 })]);
    assert.deepEqual(read(), initial);
  }
});
