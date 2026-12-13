'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { readSessionDetail } = require('../../src/shared/sessionDetail');
const { projectSessionDetail } = require('../../src/electron/renderer/dashboard/sessionPlugins');
const id = n => '00000000-0000-7000-8000-' + String(n).padStart(12,'0');
const key = n => 'rollout-2026-12-12T12-00-00-' + id(n);
const stamp = new Date(2026, 11, 12, 12).toISOString();
const row = (type,payload,timestamp=stamp) => JSON.stringify({type,timestamp,payload}) + '\n';
const ev = (type,extra) => row('event_msg',{type,...extra});
const header = (n,parent) => row('session_meta',{id:id(n),source:parent?{subagent:{thread_spawn:{parent_thread_id:id(parent)}}}:'vscode',...(parent?{parent_thread_id:id(parent)}:{})});
const start = n => ev('task_started',{turn_id:id(n),root_turn_id:id(n)})+ev('user_message',{message:'private-prompt-'+n});
const use = (input_tokens,cached_input_tokens,output_tokens=10) => ({input_tokens,cached_input_tokens,output_tokens,total_tokens:input_tokens+output_tokens});
const tick = usage => ev('token_count',{info:{last_token_usage:usage}});
function receipt(thread,root,response,usage,ts) {
  return row('token_usage_record',{turn_id:id(response+100),thread_id:id(thread),root_turn_id:id(root),response_id:'resp-'+response,usage,model:'private-model'},ts);
}
function fixture(t) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'tm-turns-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const dir=path.join(home,'.codex','sessions','2026','12','12');
  fs.mkdirSync(dir,{recursive:true});
  const write=(n,body)=>fs.writeFileSync(path.join(dir,key(n)+'.jsonl'),body);
  const sessions={};
  function add(n,parentSessionId,costUsd,totalTokens) {
    sessions['codex:'+key(n)]={client:'codex',sessionId:key(n),nativeSessionId:id(n),parentSessionId,costUsd,totalTokens};
  }
  add(1,null,10,1120);add(2,key(1),3,320);
  write(1,header(1)+start(11)+tick(use(100,90))+tick(use(900,450))+start(12)+tick(use(90,0)));
  const a=receipt(2,11,1,use(200,180)),b=receipt(2,12,2,use(100,10));
  write(2,header(2,1)+a+a+b);
  function read(options={}) {
    const { turnSources }=require('../../src/shared/codexTurnAttribution');
    const plan=turnSources({deviceId:'local',allTime:{sessions}},'local',key(1));
    return readSessionDetail({client:'codex',sessionId:key(1),sessionCost:10,home,env:{},turnSources:plan,...options});
  }
  const project=detail=>projectSessionDetail(detail,{showTitles:false,locale:'en',formatCost:v=>v.toFixed(4)});
  return {read,write,add,project,sessions,dir};
}
test('a reused child is partitioned by root, deduplicated, and contributes weighted hits without changing native totals',t=>{
  const {read,project}=fixture(t);
  const detail=read();
  assert.equal(detail.totals.totalTokens,1120);
  const data=project(detail);
  const [first,second]=data.rows.slice().reverse();
  assert.deepEqual(data.rows.map(r=>r.value).sort((a,b)=>a-b),[210,1230]);
  const r=data.rows.find(r=>r.value===1230);
  assert.equal(r.hitRate,720/1200);
  assert.equal(r.main.value,1020);
  assert.equal(r.main.hitRate,540/1000);
  assert.equal(r.agents.length,1);
  assert.equal(r.agents[0].turns.length,1);
  assert.equal(r.agents[0].turns[0].hitRate,.9);
  assert.equal(r.turns[0].hitRate,.9);
  assert.equal(r.turns[1].hitRate,.5);
  assert.equal(r.costText,(10*1020/1120+3*210/320).toFixed(4));
  assert.equal(data.rows.find(x=>x.value===210).turns[0].hitRate,0);
  assert.doesNotMatch(JSON.stringify(data),/private-|resp-|rollout-|00000000-/);
  assert.ok(first&&second);
});
test('period, invalid parent and unmatched roots cannot donate spend to a visible row',t=>{
  const {read,project,write}=fixture(t);
  write(2,header(2,1)+receipt(2,11,1,use(100,0),'2026-10-01T12:00:00Z')+receipt(2,99,2,use(200,50)));
  const data=project(read({period:'range:2026-12-12:2026-12-12'}));
  assert.equal(data.rows.reduce((a,r)=>a+r.value,0),1120);
  assert.ok(data.incomplete);
  write(2,header(2,3)+receipt(2,11,2,use(200,50)));
  assert.equal(project(read()).rows.reduce((a,r)=>a+r.value,0),1120);
});
test('missing cache values and unknown prices stay unknown, and inactive plugin reads remain native',t=>{
  const {read,project,write,sessions}=fixture(t);
  write(1,header(1)+start(11)+tick(use(100,undefined)));
  sessions['codex:'+key(2)].unpricedTokens=1;
  const data=project(read());
  assert.equal(data.rows[0].hitRate,null);
  assert.equal(data.rows[0].turns[0].hitRate,null);
  assert.equal(data.rows[0].agents[0].costText,null);
  assert.ok(data.rows[0].partial);
  assert.equal(read({turnSources:null}).exchanges[0].agents,undefined);
});
test('nested agents count once under their root, unrelated and mismatched records are excluded', t=>{
  const {read,project,write,add}=fixture(t);
  add(3,key(2),1,20);
  write(3,header(3,2)+receipt(3,11,3,use(10,5))+receipt(5,11,4,use(1000,99)));
  add(4,null,10,200);
  write(4,header(4,1)+receipt(4,11,7,use(190,10)));
  const r=project(read()).rows.find(r=>r.main?.value===1020);
  assert.equal(r.value,1250);
  assert.equal(r.agents.length,2);
});

test('a merged ledger never contributes prices but preserves an explicit zero hit rate',t=>{
  const {read,project,sessions}=fixture(t);
  const {turnSources}=require('../../src/shared/codexTurnAttribution');
  const plan=turnSources({deviceId:'local',allTime:{sessions},wslStatus:{withData:['codex']}},'local',key(1));
  const report=project(read({turnSources:plan,sessionCost:0}));
  assert.ok(report.incomplete);
  const row=report.rows.find(r=>r.value===100);
  assert.equal(row.costText,null);
  assert.equal(row.turns[0].hitRate,0);
  assert.equal(row.agents,undefined);
});

test('unpriced main rows, ambiguous storage and cross-account children fail closed',t=>{
  const {read,project,write,sessions,dir}=fixture(t);
  sessions['codex:'+key(1)].unpricedTokens=1;
  const partial=project(read());
  assert.equal(partial.rows[0].main.costText,null);
  assert.equal(partial.rows[0].turns[0].costText,null);
  assert.equal(partial.rows[0].partial,true);
  write(2,header(2,1).replace('"source"', '"creator_account_id":"foreign","source"')+receipt(2,11,8,use(310,10)));
  assert.ok(!project(read()).rows.some(r=>r.agents));
  write(2,header(2,1)+receipt(2,11,1,{...use(100,40),reasoning_output_tokens:'SECRET-PAYLOAD'}));
  const result=read();
  assert.equal(result.incomplete,true);
  assert.doesNotMatch(JSON.stringify(result),/SECRET-PAYLOAD/);
  fs.copyFileSync(path.join(dir,key(2)+'.jsonl'),path.join(dir,key(2)+'.jsonl.zst'));
  assert.ok(!project(read()).rows.some(r=>r.agents));
});
