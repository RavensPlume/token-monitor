// @ts-check
'use strict';
const { createHash } = require('node:crypto');

/** @typedef {Record<string,any>} Item */

// Keep only numeric counters. Missing fields can match other omissions, while
// malformed fields (NaN) can never establish that these are the same request.
/** @param {unknown} value */
function counter(value) {
  if (value == null) return null;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : NaN;
}

/** @param {Item} usage */
function counters(usage) {
  return [
    counter(usage?.input_tokens ?? usage?.inputTokens),
    counter(usage?.cached_input_tokens ?? usage?.cachedInputTokens),
    counter(usage?.output_tokens ?? usage?.outputTokens),
    counter(usage?.reasoning_output_tokens ?? usage?.reasoningOutputTokens),
    counter(usage?.total_tokens ?? usage?.totalTokens),
    counter(usage?.cache_write_input_tokens ?? usage?.cacheWriteInputTokens)
  ];
}

// Some old transcripts flush the previous model items just after token_count.
const FLUSH_MS = 100;
const RECENT_RECEIPTS = 256;

/** @param {any} content */
function explicitlyEmpty(content) {
  return typeof content === 'string' ? !content.trim()
    : Array.isArray(content) && content.every(part =>
      part?.type === 'output_text' && typeof part.text === 'string' && !part.text.trim());
}

function request(start = NaN, lastCount = NaN) {
  return {
    start, lastCount, next: NaN, seenOutput: false, onlyEmpty: true,
    early: /** @type {{at:number,start:number,onlyEmpty:boolean}|null} */ (null),
    outputAt: /** @type {number|null} */ (null),
    replay: /** @type {ReturnType<typeof counters>|null} */ (null),
    record: /** @type {{at:number, counts:ReturnType<typeof counters>,receipt:string}|null} */ (null)
  };
}

class RequestMetrics {
  /** @param {Set<string>} [receipts] */
  constructor(receipts = new Set()) {
    this.receipts = receipts;
  }

  // A count can be dated even when it has no context-window capacity.
  lastUsageAt = -Infinity;
  /** @type {{tokPerSec:number|null, sampledAt:number|null, cacheHitRate:number|null}} */
  result = { tokPerSec: null, sampledAt: null, cacheHitRate: null };

  pending = request();

  /** @param {number} at */
  startTurn(at) {
    this.pending = request(at);
  }

  /** @param {number} at @param {boolean} empty */
  output(at, empty) {
    const p = this.pending;
    if (!p.seenOutput && !p.record && at >= p.lastCount && at - p.lastCount <= FLUSH_MS) {
      // Don't freeze the next start on a possible late flush. Keep only the
      // evidence needed if a new count or receipt confirms a fast response.
      p.early = { at, start: p.start, onlyEmpty: empty && (p.early?.onlyEmpty ?? true) };
      return;
    }
    p.early = null;
    // Missing timestamps do not erase evidence of a tool or reasoning item.
    p.seenOutput = true;
    p.onlyEmpty &&= empty;
    if (Number.isFinite(at)) p.outputAt = at;
  }

  confirmEarly() {
    const p = this.pending;
    const early = p.early;
    if (!early) return;
    if (p.start > early.at) {
      // A tool returned while the item was provisional. A later receipt
      // belongs to the request after that tool; a legacy count alone can
      // instead close the fast preceding call and preserve the tool boundary.
      if (p.record && p.record.at >= p.start) return;
      p.next = p.start;
      p.start = early.start;
    }
    p.seenOutput = true;
    p.onlyEmpty = early.onlyEmpty;
    p.outputAt = early.at;
  }

  /** @param {Item} usage */
  matchesPending(usage) {
    const record = this.pending.record;
    const counts = counters(usage);
    return !!record && record.counts.every((value,i)=>value===counts[i]);
  }

  /** @param {Item|undefined} usage @param {number} at */
  ignoreCount(usage, at) {
    const replay = this.pending.replay;
    if (usage && replay) {
      this.pending.replay = null;
      const counts = counters(usage);
      if (replay.every((n, i) => n === counts[i])) return true;
    }
    return Number.isFinite(this.lastUsageAt) && (!Number.isFinite(at) || at < this.lastUsageAt);
  }

  /** @param {Item} row @param {number} at */
  apply({ type, payload }, at) {
    const pending = this.pending;
    if (type === 'token_usage_record') {
      const id = payload?.request_id ?? payload?.requestId;
      const counts = counters(payload?.usage);
      // Receipts need no total_tokens or cumulative snapshot. A late copy may
      // arrive between a newer request's receipt and its matching count.
      const receipt = typeof id === 'string' && id.length > 0 && id.length <= 512 ?
        createHash('sha256').update(id).digest('hex') + ':' + counts.join(',') : '';
      if (at < this.lastUsageAt || (receipt && this.receipts.has(receipt))) {
        pending.replay = counts;
        return;
      }
      pending.replay = null;
      pending.record = { at, counts, receipt };
      return;
    }
    if (type === 'event_msg') {
      switch (payload.type) {
        case 'task_started':
        case 'user_message': this.startTurn(at); break;
        case 'task_complete':
        case 'turn_aborted': this.pending = request(); break;
        case 'agent_message':
          if (!pending.record) this.output(at, explicitlyEmpty(payload.message));
          break;
        case 'token_count': this.accept(payload.info?.last_token_usage ?? payload.info?.lastTokenUsage, at); break;
      }
      return;
    }
    if (type !== 'response_item') return;
    switch (payload.type) {
      case 'function_call_output':
      case 'custom_tool_call_output':
        // Results may arrive while output is streaming. Only a result after
        // completion can start the next request, even if token_count is late.
        if (!Number.isFinite(at)) return;
        if (!pending.seenOutput && !pending.record) {
          if (!Number.isFinite(pending.start) || at > pending.start) pending.start = at;
          if (at >= pending.lastCount) pending.lastCount = NaN;
        } else if (!Number.isFinite(pending.next) || at > pending.next) pending.next = at;
        return;
      case 'message':
        if (payload.role === 'user') this.startTurn(at);
        if (payload.role !== 'assistant') return;
        // falls through
      case 'agent_message':
        return this.output(at, explicitlyEmpty(payload.content));
      case 'reasoning':
      case 'function_call':
      case 'custom_tool_call':
        return this.output(at, false);
      default: return;
    }
  }

  /** @param {Item|undefined} usage @param {number} at */
  accept(usage, at) {
    if (!usage) return;
    if (Number.isFinite(at)) this.lastUsageAt = at;
    const counts = counters(usage);
    const [input, cached, output, reasoning] = counts;
    this.result.cacheHitRate = input != null && input > 0 && cached != null && cached <= input ? cached / input : null;
    const { record, outputAt, start, next, seenOutput, onlyEmpty } = this.pending;
    const end = record?.at ?? outputAt;
    if (end === null && !seenOutput) return; // Idle or repeated counters do not renew timing.

    // token_count can follow slow local tools. Use only matching accounting,
    // or the last emitted model item for older rollouts without such a record.
    const matched = !record || record.counts.every((n, i) => n === counts[i]);
    if (matched && record?.receipt) {
      this.receipts.add(record.receipt);
      if (this.receipts.size > RECENT_RECEIPTS) {
        const oldest = this.receipts.values().next().value;
        if (oldest) this.receipts.delete(oldest);
      }
    }
    const timed = matched && end !== null && start > 0 && end > start && end <= at
      && (outputAt === null || (outputAt >= start && outputAt <= end));
    if (timed && (this.result.sampledAt === null || end > this.result.sampledAt)
        && Number.isFinite(input) && output != null && output > 0
        && (!seenOutput || !onlyEmpty || (reasoning != null && reasoning > 0))) {
      this.result.tokPerSec = output * 1000 / (end - start);
      this.result.sampledAt = end;
    }
    // A skipped sample never extends the old rate's lifetime. Prefer the last
    // completed tool result, otherwise a consecutive request starts at count.
    let boundary = NaN;
    if (timed) boundary = next >= end && next <= at ? next : at;
    this.pending = request(boundary, at);
  }
}

// A quota change can repeat the previous snapshot. This key is deliberately
// all numeric and cannot be used to infer or expose the prompt.
/** @param {Item} info */
function snapshotKey(info) {
  const totals = counters(info?.total_token_usage ?? info?.totalTokenUsage);
  const last = counters(info?.last_token_usage ?? info?.lastTokenUsage);
  const hasUsage = last[4] != null || (last[0] != null && last[2] != null);
  if (!hasUsage || [...totals,...last].some(Number.isNaN)) return '';
  return JSON.stringify([totals,last,info.model_context_window ?? info.modelContextWindow ?? info.context_window ?? info.contextWindow]);
}
module.exports = { RequestMetrics, snapshotKey };
