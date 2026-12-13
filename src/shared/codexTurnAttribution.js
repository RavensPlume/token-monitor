// @ts-check
'use strict';

// Optional native Codex accounting for a single Dashboard drawer. The worker
// joins IDs here; only numeric breakdowns and drawer-local ordinals leave it.
const fs = require('node:fs');
const path = require('node:path');
const { codexSessionHomes } = require('./sessionFiles');
const { readCompressedCodexTranscript } = require('./providers/codex/transcript');

/** @typedef {Record<string,any>} Row */
/** @typedef {{key:string,id:string,parent:string,cost:number|null,total:number}} Child */
/** @typedef {{id:string,children:Child[],incomplete:boolean,unpriced:boolean}} Plan */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_FILES = 256;
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_REQUESTS = 50000;

/** @param {Row|null} device @param {string} deviceId @param {string} key @returns {Plan|null} */
function turnSources(device, deviceId, key) {
  if (!deviceId || device?.deviceId !== deviceId) return null;
  const sessions = (device.allTime ?? device.periods?.allTime)?.sessions;
  const selected = sessions?.['codex:' + key];
  if (selected?.client !== 'codex' || selected.sessionId !== key || !UUID.test(selected.nativeSessionId)
      || selected.usageSource === 'codex-dots-local') return null;
  // The local transcript still supplies cache evidence, but a merged ledger
  // cannot price it or establish exclusive ownership of the subagents.
  if (device.wslStatus?.withData?.includes('codex')) {
    return { id:selected.nativeSessionId, children:[], incomplete:true, unpriced:true };
  }
  /** @type {Map<string,Row[]>} */
  const children = new Map();
  for (const entry in sessions) {
    const row = sessions[entry];
    if (!row?.parentSessionId || row.client !== 'codex' || entry !== 'codex:' + row.sessionId ||
        (row.parentClient && row.parentClient !== 'codex')) continue;
    const parent = sessions['codex:' + row.parentSessionId]?.nativeSessionId || row.parentSessionId;
    if (!UUID.test(parent)) continue;
    const list = children.get(parent) || [];
    list.push(row);
    children.set(parent,list);
  }
  const id = selected.nativeSessionId;
  /** @type {Plan} */
  const plan = { id, children: [], incomplete: false,
    unpriced: !(selected.costUsd > 0) || selected.unpricedTokens > 0 };
  const queue = [id], visited = new Set(queue);
  for (const parent of queue) {
    for (const row of children.get(parent) || []) {
      if (plan.children.length >= MAX_FILES) {
        plan.incomplete = true;
        return plan;
      }
      const child = row.nativeSessionId;
      if (!UUID.test(child) || child === id || row.usageSource === 'codex-dots-local' ||
          !/^(?:rollout-)?[\w.-]{1,255}$/.test(row.sessionId) || !row.sessionId.includes(child)) {
        plan.incomplete = true;
        continue;
      }
      const cost = Number.isFinite(row.costUsd) && row.costUsd > 0 && !row.unpricedTokens ? row.costUsd : null;
      plan.children.push({key:row.sessionId,id:child,parent,cost,total:row.totalTokens});
      if (!visited.has(child)) { visited.add(child);queue.push(child); }
    }
  }
  return plan;
}

/** @param {Row} u */
function validInput(u) {
  return Number.isSafeInteger(u.input_tokens) && u.input_tokens >= 0 &&
    Number.isSafeInteger(u.cached_input_tokens) && u.cached_input_tokens >= 0 &&
    u.cached_input_tokens <= u.input_tokens;
}

/** @param {Row} u */
function buckets(u) {
  const input = u?.input_tokens, output = u?.output_tokens;
  if (!Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 0 || output < 0 ||
      !Number.isSafeInteger(input+output) || input+output === 0) return null;
  const known = validInput(u);
  const cacheRead = known ? u.cached_input_tokens : null;
  return { input:known ? input-cacheRead : null, cacheRead, output, cacheWrite:0,
    reasoning: Number.isSafeInteger(u.reasoning_output_tokens) && u.reasoning_output_tokens >= 0 &&
      u.reasoning_output_tokens <= output ? u.reasoning_output_tokens : null, total:input+output };
}

/** @param {Row} p */
function origin(p) {
  return JSON.stringify([p.creator_user_id,p.creator_account_id,p.account_scoped]);
}

// Pin configured session roots (including Windows junctions). A duplicate
// key has no unique owner, including an archived or compressed copy.
/** @param {string} root @param {Set<string>} wanted @param {{entries:number}} budget */
function catalog(root,wanted,budget) {
  /** @type {Map<string,string>} */
  const files=new Map();
  /** @param {string} dir @param {number} depth */
  function walk(dir,depth) {
    if (depth>32) throw Error('Directory limit');
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if (--budget.entries<0) throw Error('Entry limit');
      if (entry.isDirectory()) walk(path.join(dir,entry.name),depth+1);
      else if (entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name)) {
        const key=entry.name.replace(/\.jsonl(?:\.zst)?$/,'');
        if (wanted.has(key)) files.set(key,files.has(key)?'':path.join(dir,entry.name));
      }
    }
  }
  for (const name of ['sessions','archived_sessions']) {
    const dir=path.join(root,name);
    if (fs.lstatSync(dir,{throwIfNoEntry:false})) walk(fs.realpathSync.native(dir),0);
  }
  return files;
}

/** @param {string} file @param {Child} child @param {{bytes:number,requests:number}} budget @param {string} account */
function childRecords(file, child, budget,account) {
  const stat = fs.lstatSync(file,{bigint:true});
  if (!stat.isFile() || Number(stat.size)>budget.bytes || path.relative(file,fs.realpathSync.native(file))) throw Error('Unreadable session');
  const data = file.endsWith('.zst') ? readCompressedCodexTranscript(file) : fs.readFileSync(file);
  if ((budget.bytes-=data.length)<0) throw Error('Session budget exceeded');
  const final = fs.lstatSync(file,{bigint:true});
  if (stat.dev!==final.dev || stat.ino!==final.ino || stat.size!==final.size || stat.mtimeNs!==final.mtimeNs) throw Error('Session changed');
  /** @type {Row[]} */
  const requests = [];
  let header = false, ticks = false, incomplete = false;
  for (let start=0;start<data.length;) {
    const end = data.indexOf(10,start);
    const line = data.subarray(start,end<0?data.length:end);
    start = end<0 ? data.length : end+1;
    if (!line.length) continue;
    // Never parse assistant text, prompts, tool arguments or tool outputs.
    const head = line.subarray(0,512).toString('utf8');
    const type = /^\s*\{(?:\s*"(?:timestamp|ordinal)"\s*:\s*(?:"[^"]+"|\d+)\s*,)*\s*"type"\s*:\s*"([a-z_]+)"/.exec(head)?.[1];
    if (!header) {
      if (type !== 'session_meta' || line.length>8*1024*1024) throw Error('Missing header');
      const p = JSON.parse(line.toString('utf8')).payload;
      const source = p?.source?.subagent;
      const parent = source?.thread_spawn?.parent_thread_id;
      if (!source || p.id!==child.id || origin(p)!==account || (p.parent_thread_id??parent)!==child.parent ||
          (parent && parent!==child.parent)) throw Error('Wrong source');
      header=true;
      continue;
    }
    if (type==='session_meta') throw Error('Duplicate header');
    if (type==='event_msg' && /"type"\s*:\s*"token_count"/.test(head)) ticks=true;
    if (type!=='token_usage_record') continue;
    if (--budget.requests<0 || line.length>1024*1024) throw Error('Request limit');
    const {timestamp,payload:p}=JSON.parse(line.toString('utf8'));
    const tokens = buckets(p?.usage);
    if (!tokens || p?.thread_id!==child.id || typeof p.response_id!=='string' || !p.response_id ||
        p.response_id.length>512 || !UUID.test(p.root_turn_id) || !Number.isFinite(Date.parse(timestamp))) {
      incomplete = true;
      continue;
    }
    requests.push({timestamp,root:p.root_turn_id,receipt:p.response_id,tokens});
  }
  if (!header || (!requests.length && (ticks || child.total>0))) throw Error('No usable receipts');
  return { requests, incomplete };
}

/** @param {Row[]} rows */
function rate(rows) {
  let cached=0,input=0;
  for (const row of rows) {
    const t=row.tokens;
    if (!t || t.input==null || t.cacheRead==null || row.cacheUnknown) return null;
    cached+=t.cacheRead;
    input+=t.input+t.cacheRead;
  }
  return input>0 ? cached/input : null;
}

/** @param {Plan} plan */
function createAttribution(plan) {
  /** @type {WeakMap<object,{owner:string,cacheKnown:boolean}>} */
  const usage = new WeakMap();
  /** @type {Set<string>} */
  const seen = new Set();
  let owner = '', account = '';
  return {
    /** @param {Row} row */
    observe(row) {
      const p=row.payload;
      if (row.type==='session_meta' && p?.id===plan.id && !account) account=origin(p);
      if (row.type==='event_msg' && p?.type==='task_started') owner=UUID.test(p.turn_id)?p.turn_id:'';
      if (row.type==='turn_context' && UUID.test(p?.turn_id)) owner=p.turn_id;
      if (row.type==='event_msg' && (p?.type==='task_complete'||p?.type==='turn_aborted')) owner='';
      if (row.type==='token_usage_record' && typeof p?.response_id==='string' && p.response_id.length<=512) {
        if (seen.size < MAX_REQUESTS) seen.add(p.response_id);
        else plan.incomplete = true;
      }
    },
    /** @param {object} tokens @param {Row} u */
    record(tokens,u) { usage.set(tokens,{owner,cacheKnown:validInput(u)}); },

    /** @param {Row[]} exchanges @param {string} file @param {string} home @param {Row} options
     * @param {(stamp:string)=>boolean} inPeriod */
    join(exchanges,file,home,options,inPeriod) {
      /** @type {Map<string,Row|null>} */
      const byTurn = new Map();
      for (const ex of exchanges) {
        if (plan.unpriced || !(ex.costEstimate>0)) ex.costEstimate=null;
        for (const turn of ex.turns) {
          if (ex.costEstimate==null) turn.costEstimate=null;
          const fact=usage.get(turn.tokens);
          if (!fact?.cacheKnown) turn.cacheUnknown=true;
          turn.hitRate=rate([turn]);
          if (!fact?.owner) continue;
          if (!byTurn.has(fact.owner)) byTurn.set(fact.owner,ex);
          else if (byTurn.get(fact.owner)!==ex) byTurn.set(fact.owner,null);
        }
        ex.hitRate=rate(ex.turns);
      }
      let incomplete=plan.incomplete;
      if (!plan.children.length || seen.size >= MAX_REQUESTS) return incomplete;
      const budget={bytes:MAX_BYTES,requests:MAX_REQUESTS,entries:100000};
      const parentKey=path.basename(file).replace(/\.jsonl(?:\.zst)?$/,'');
      const wanted=new Set([parentKey,...plan.children.map(x=>x.key)]);
      const matches=codexSessionHomes({ homeDir:home,env:options.env,customScanPaths:options.customScanPaths })
        .map((/** @type {string} */ root)=>catalog(root,wanted,budget));
      const sources=matches.filter((/** @type {Map<string,string>} */ files)=>files.has(parentKey));
      if (!account || sources.length!==1 || sources[0].get(parentKey)!==fs.realpathSync.native(file)) return true;
      const ids=new Map();
      const verified=new Set([plan.id]);
      for (const child of plan.children) {
        const pathName=sources[0].get(child.key);
        if (!pathName || !verified.has(child.parent) || matches.some((/** @type {Map<string,string>} */ m)=>m!==sources[0]&&m.has(child.key))) {
          incomplete=true;
          continue;
        }
        let records;
        try { records=childRecords(pathName,child,budget,account); } catch { incomplete=true; continue; }
        if (records.incomplete) incomplete=true;
        verified.add(child.id);
        if (!ids.has(child.id)) ids.set(child.id,ids.size+1);
        const index=ids.get(child.id);
        const unique=records.requests.filter(r=>{
          if (seen.has(r.receipt)) return false;
          seen.add(r.receipt);
          return true;
        });
        const total=unique.reduce((sum,r)=>sum+r.tokens.total,0);
        if (total!==child.total) incomplete=true;
        for (const r of unique) {
          if (!inPeriod(r.timestamp)) continue;
          const ex=byTurn.get(r.root);
          if (!ex) {incomplete=true;continue;}
          ex.agents ??= [];
          let agent=ex.agents.find((/** @type {Row} */ a)=>a.index===index);
          if (!agent) { agent={index,turns:[]};ex.agents.push(agent); }
          const costEstimate=child.cost!==null && !records.incomplete && total===child.total ? child.cost*r.tokens.total/total : null;
          agent.turns.push({tokens:r.tokens,hitRate:rate([r]),costEstimate});
        }
      }
      return incomplete;
    }
  };
}

module.exports = { turnSources, createAttribution };
