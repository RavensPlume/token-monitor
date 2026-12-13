// @ts-check
'use strict';

const { createHash } = require('node:crypto');
const { normalizeSessionContext } = require('../../shared/sessionContext');
const { RequestMetrics, snapshotKey } = require('./metrics');
const { SessionActivity } = require('./sessionActivity');

/** @typedef {(text:string)=>number} Count */
/** @typedef {Record<string,any>} Item */
/** @typedef {'session'|'replacement'|'unknown'} Scope */
/** @typedef {'estimated'|'partial'|'unavailable'} Status */

function snapshot() {
  return {
    counts: { toolOutput: 0, user: 0, assistant: 0, toolCall: 0, instructions: 0 },
    explicitBase: false,
    reasons: new Set(/** @type {string[]} */ ([]))
  };
}

/** @typedef {ReturnType<typeof snapshot>} Snapshot */
/** @typedef {keyof Snapshot['counts']} Category */

/** @param {Snapshot} state */
function copy(state) {
  return { ...state, counts: { ...state.counts }, reasons: new Set(state.reasons) };
}

/** @param {string} text */
function digest(text) {
  return createHash('sha256').update(text.trim()).digest('hex');
}

// Mirrors the provider's private contextFromInfo. Never use total_token_usage.
/** @param {Item} info */
function occupancy(info) {
  const usage = info.last_token_usage || info.lastTokenUsage;
  return normalizeSessionContext({
    contextTokens: usage?.total_tokens ?? usage?.totalTokens,
    contextWindow: info.model_context_window ?? info.modelContextWindow ?? info.context_window ?? info.contextWindow
  });
}

/** @param {string} role @param {unknown} kind @param {string} text @returns {Category|null} */
function category(role, kind, text) {
  if (role === 'assistant') return 'assistant';
  if (role === 'system' || role === 'developer') return 'instructions';
  if (role === 'tool') return 'toolOutput';
  if (role !== 'user') return null;
  if (typeof kind === 'string') {
    if (kind.startsWith('user.')) return 'user';
    if (kind.endsWith('.instructions') || /^(agents_md|permissions|skills?|plugins|environment|developer|system)\./.test(kind)) {
      return 'instructions';
    }
    return null;
  }
  // Older rollouts predate semantic kinds. Only recognize host envelopes.
  return /^\s*(?:# AGENTS\.md instructions\b|<(?:environment_context|permissions instructions|skill|INSTRUCTIONS)>)/i.test(text)
    ? 'instructions' : 'user';
}

const compact = new Set(['compacted', 'context_compacted', 'context_compaction', 'compaction', 'compaction_summary']);
const textKinds = new Set(['text', 'input_text', 'output_text']);

/** @param {unknown} body */
function validBody(body) {
  return typeof body === 'string' || (Array.isArray(body) && body.every(part =>
    typeof part?.type === 'string' && part.type.trim() && (!textKinds.has(part.type) || typeof part.text === 'string')
  ));
}

/** @param {Item} entry */
function validReplacement(entry) {
  if (typeof entry?.type !== 'string' || !entry.type.trim()) return false;
  switch (entry.type) {
    case 'message': return typeof entry.role === 'string' && !!entry.role.trim() && validBody(entry.content);
    case 'agent_message': return validBody(entry.content);
    case 'function_call': return typeof entry.arguments === 'string';
    case 'custom_tool_call': return typeof entry.input === 'string';
    case 'function_call_output':
    case 'custom_tool_call_output': return validBody(entry.output);
    default: return true; // A future item can coexist with verified, visible text.
  }
}

// Replay keeps numeric checkpoints, never message bodies. A valid replacement
// starts a new history even if earlier records were unreadable.
class ContextHistory {
  /** @param {Item} meta @param {Count} count */
  constructor(meta, count) {
    this.count = count;
    this.activity = new SessionActivity();
    const base = meta.base_instructions?.text ?? meta.base_instructions;
    this.baseHash = typeof base === 'string' && base ? digest(base) : null;
    this.baseCount = this.baseHash ? count(base) : 0;
    /** @type {Scope} */
    this.scope = 'session';
    this.state = snapshot();
    /** @type {Snapshot[]} */
    this.turns = [];
    /** @type {Snapshot|null} */
    this.beforeTask = null;
    /** @type {Map<string,number>} */
    this.echoes = new Map();
    /** @type {ReturnType<typeof occupancy>} */
    this.context = null;
    /** @type {number|null} */
    this.measuredAt = null;
    /** @type {'current'|'previous'|'inherited'|'waiting'} */
    this.meterStatus = 'waiting';
    this.model = typeof meta.model === 'string' ? meta.model : '';
    /** @type {number | null} */
    this.expectedCapacity = null;
    this.lastSnapshot = '';
    /** @type {Set<string>} */
    this.receipts = new Set();
    this.metrics = new RequestMetrics(this.receipts);
    this.awaitingNotice = false;
    this.updatedAt = 0;
  }

  clearMeter() {
    this.expectedCapacity = null;
    this.context = null;
    this.measuredAt = null;
    this.meterStatus = 'waiting';
    this.metrics = new RequestMetrics(this.receipts);
  }

  /** @param {Scope} scope */
  reset(scope) {
    this.scope = scope;
    this.state = snapshot();
    this.clearMeter();
    this.beforeTask = null;
    this.awaitingNotice = false;
    this.turns.length = 0;
    this.echoes.clear();
  }

  /** @param {string} reason */
  invalidate(reason) {
    this.reset('unknown');
    this.state.reasons.add(reason);
  }

  /** @param {unknown} n */
  rollback(n) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > this.turns.length) {
      this.invalidate('rollback');
      return;
    }
    this.state = this.turns[this.turns.length - n];
    this.turns.length -= n;
    this.clearMeter();
    this.beforeTask = null;
    this.echoes.clear();
    this.awaitingNotice = false;
  }

  /** @param {unknown} history */
  replace(history) {
    if (!Array.isArray(history) || !history.length || !history.every(validReplacement)) {
      this.invalidate('compaction');
      return;
    }
    this.reset('replacement');
    for (const entry of history) this.item(entry);
    this.awaitingNotice = true;
  }

  /** @param {Category} key @param {unknown} text */
  add(key, text) {
    if (typeof text !== 'string') this.state.reasons.add('unknown');
    else if (key === 'instructions' && this.baseHash && digest(text) === this.baseHash) this.state.explicitBase = true;
    else if (text) this.state.counts[key] += this.count(text);
  }

  /** @param {Item} item @param {string} role @param {unknown} body */
  content(item, role, body) {
    const parts = typeof body === 'string' ? [{ type: 'text', text: body }] : body;
    if (!Array.isArray(parts)) {
      this.state.reasons.add('unknown');
      if (role === 'user') this.turns.length = 0;
      return;
    }
    const kinds = item.internal_chat_message_metadata_passthrough?.content_item_kinds ?? item.content_item_kinds;
    /** @type {[Category,string,number][]} */
    const fragments = [];
    let userTurn = false;
    let uncertain = false;
    const missing = new Set();
    for (const [index, part] of parts.entries()) {
      const kind = kinds?.[index];
      if (kinds != null && (!Array.isArray(kinds) || typeof kind !== 'string')) {
        missing.add('metadata');
        uncertain = true;
        continue;
      }
      const key = category(role, kind, typeof part?.text === 'string' ? part.text : '');
      if (key === 'user') userTurn = true;
      if (!key) uncertain = true;
      if (['input_image', 'image', 'output_image'].includes(part?.type)) missing.add('image');
      else if (key && textKinds.has(part?.type) && typeof part.text === 'string') {
        fragments.push([key, part.text, index]);
      } else missing.add('unknown');
    }
    if (role === 'user' && !userTurn && (uncertain || !parts.length)) {
      // An earlier checkpoint may now be the wrong turn for a rollback.
      this.turns.length = 0;
      this.beforeTask = null;
      this.echoes.clear();
      missing.add('metadata');
    } else if (userTurn) {
      this.turns.push(this.beforeTask ?? copy(this.state));
      this.beforeTask = null;
      this.echoes.clear();
    }
    for (const reason of missing) this.state.reasons.add(reason);
    if (role === 'assistant' && fragments.length) {
      // Pair only opposite representations. Repeating an ordinary assistant
      // message is legitimate, as is repeating a reply in a different turn.
      const key = digest(fragments.map(([, text]) => text).join(''));
      const direction = item.type === 'agent_message' ? -1 : 1;
      const balance = this.echoes.get(key) ?? 0;
      this.echoes.set(key, balance + direction);
      if (balance * direction < 0) return;
    }
    for (let start = 0; start < fragments.length;) {
      let end = start + 1;
      // Only join consecutive instruction parts for comparison. Gaps can
      // contain images or unrecognized content, even within a single role.
      if (this.baseHash && fragments[start][0] === 'instructions') {
        while (fragments[end]?.[0] === 'instructions' && fragments[end][2] === fragments[end - 1][2] + 1) end++;
        if (end > start + 1 && digest(fragments.slice(start, end).map(([, text]) => text).join('')) === this.baseHash) {
          this.state.explicitBase = true;
          start = end;
          continue;
        }
      }
      while (start < end) {
        const [key, text] = fragments[start++];
        this.add(key, text);
      }
    }
  }

  /** @param {Item} item */
  item(item) {
    const reasons = this.state.reasons;
    switch (item.type) {
      case 'message': this.content(item, item.role, item.content); break;
      case 'agent_message': this.content(item, 'assistant', item.content); break;
      case 'function_call': this.add('toolCall', item.arguments); break;
      case 'custom_tool_call': this.add('toolCall', item.input); break;
      case 'function_call_output':
      case 'custom_tool_call_output':
        this.content(item, 'tool', item.output);
        break;
      case 'reasoning': reasons.add('reasoning'); break;
      case 'image_generation_call': reasons.add('image'); break;
      case 'additional_tools': reasons.add('metadata'); break;
      case 'configuration_update':
      case 'compaction_trigger': break; // Controls without visible text.
      default: reasons.add(compact.has(item.type) ? 'compaction' : 'unknown');
    }
    // A user message creates its rollback checkpoint inside content().
    if (item.encrypted_content || item.encrypted_function_args || item.truncated) reasons.add('unknown');
  }

  /** @param {Item} row @param {boolean} [ancestor] */
  apply(row, ancestor = false) {
    const at = typeof row?.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (at > this.updatedAt) this.updatedAt = at;
    if (row?.type === 'session_meta') throw new Error('Unexpected transcript header');
    const payload = row?.payload;
    const type = row?.type === 'event_msg' || row?.type === 'response_item' ? payload?.type : row?.type;
    if (typeof type !== 'string') {
      if (!ancestor) this.activity.gap();
      return this.invalidate('invalid');
    }
    if (!ancestor) this.activity.apply(row);
    if (compact.has(type)) {
      // A context_compacted notification can follow the durable replacement.
      if (row.type === 'event_msg' && type === 'context_compacted' && this.awaitingNotice
        && !Object.hasOwn(payload, 'replacement_history')) {
        this.awaitingNotice = false;
      } else this.replace(payload?.replacement_history);
      return;
    }
    if (type === 'thread_rolled_back') return this.rollback(payload?.num_turns);
    if (type === 'context_truncated' || type === 'thread_truncated') return this.invalidate('invalid');
    // Late rows still belong in the transcript and activity breakdown. Only
    // their meter effects (including new request boundaries) are obsolete.
    this.updateMeter(row, type, at);
    if (row.type === 'turn_context' || row.type === 'token_usage_record') return;
    if (row.type === 'event_msg') {
      if (type === 'task_started') {
        this.awaitingNotice = false;
        this.beforeTask = copy(this.state);
      }
      if (type === 'task_complete' || type === 'turn_aborted') this.beforeTask = null;
      return; // UI events often mirror a response_item.
    }
    if (this.scope === 'unknown') return;
    this.awaitingNotice = false;
    if (row.type === 'response_item') this.item(payload);
    else this.state.reasons.add('unknown');
  }

  /** @param {Item} row @param {string} type @param {number} at */
  updateMeter(row, type, at) {
    if (type !== 'token_count' && row.type !== 'token_usage_record' && at < this.metrics.lastUsageAt) return;
    const payload = row.payload;
    if (row.type === 'turn_context') {
      const model = typeof payload?.model === 'string' ? payload.model : '';
      const capacity = payload?.model_context_window ?? payload?.modelContextWindow;
      if ((model && this.model && model !== this.model) ||
          (this.context && capacity != null && capacity !== this.context.contextWindow)) this.clearMeter();
      this.expectedCapacity = Number.isSafeInteger(capacity) && capacity > 0 ? capacity : null;
      if (model) this.model = model;
      this.metrics.startTurn(at);
      return;
    }
    if (this.meterStatus === 'current' && (type === 'task_started' || type === 'turn_aborted' ||
        type === 'user_message' || (type === 'message' && payload?.role === 'user'))) {
      this.meterStatus = 'previous';
    }
    if (row.type === 'event_msg' && type === 'token_count') {
      const last = payload.info?.last_token_usage ?? payload.info?.lastTokenUsage;
      if (this.metrics.ignoreCount(last, at)) return;
      const key = snapshotKey(payload.info);
      const capacity = payload.info?.model_context_window ?? payload.info?.modelContextWindow ??
        payload.info?.context_window ?? payload.info?.contextWindow;
      if (this.expectedCapacity && capacity != null && capacity !== this.expectedCapacity) return;
      const pending = this.metrics.pending;
      const matches = this.metrics.matchesPending(last);
      const newReceipt = matches && !!pending.record?.receipt;
      if (newReceipt || (key && key !== this.lastSnapshot)) this.metrics.confirmEarly();
      if (key && key === this.lastSnapshot) {
        pending.early = null;
        const limit = payload.rate_limits || payload.rateLimits;
        // Real requests can carry quota data too. Only fresh, matched ids
        // disambiguate otherwise identical counts without output evidence.
        if (limit && !newReceipt && pending.outputAt === null && this.meterStatus !== 'current') return;
        if (!matches && (limit || pending.outputAt === null)) return;
      }
      if (last) {
        this.lastSnapshot = key;
        this.context = occupancy(payload.info);
        this.measuredAt = this.context && Number.isFinite(at) ? at : null;
        this.meterStatus = this.context ? 'current' : 'waiting';
      }
    }
    this.metrics.apply(row, at);
  }

  /** @param {number} mtime */
  result(mtime) {
    const counts = { ...this.state.counts };
    if (this.state.explicitBase || Object.values(counts).some(Boolean)) counts.instructions += this.baseCount;
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const reasons = [...this.state.reasons];
    if (!total && !reasons.length) reasons.push('empty');
    const shares = { ...counts };
    if (total) {
      for (const key of /** @type {Category[]} */ (Object.keys(counts))) shares[key] /= total;
    }
    /** @type {Status} */
    const status = !total ? 'unavailable' : reasons.length ? 'partial' : 'estimated';
    return {
      status, scope: this.scope, reasons, updatedAt: this.updatedAt || mtime,
      measuredAt: this.measuredAt, meterStatus: this.meterStatus,
      context: this.context && { ...this.context },
      metrics: { ...this.metrics.result }, activity: this.activity.result(),
      total: total || null, counts: total ? counts : null, shares: total ? shares : null
    };
  }
}

module.exports = { ContextHistory };
