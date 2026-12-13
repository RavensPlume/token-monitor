// @ts-check
'use strict';

/** @typedef {Record<string,any>} Item */
const MAX_IDS = 16384;

/**
 * Independent of context checkpoints: replacing the prompt does not undo
 * time already spent. Only the current session's verified pages feed this.
 * The sets stay in the worker. No turn or compaction IDs enter the result.
 */
class SessionActivity {
  /** @type {Set<string>} */
  turns = new Set();
  // Map a notification to its group until a durable row confirms it.
  /** @type {Map<string,number>} */
  compactionIds = new Map();
  /** @type {number|null} */
  workMs = null;
  partialTime = false;
  compactions = 0;
  partialCount = false;
  group = 1;
  durable = 0;
  identified = 0;
  counted = 0;

  gap() {
    this.partialTime = true;
    this.partialCount = true;
  }

  /** @param {Item} row */
  apply(row) {
    const p = row.payload;
    const event = row.type === 'event_msg' ? p?.type : null;
    if (event === 'task_started' || event === 'task_complete' || event === 'turn_aborted') {
      this.group++;
      this.durable = this.identified = this.counted = 0;
    }
    if (event === 'task_complete') {
      const id = p.turn_id;
      const ms = p.duration_ms;
      if (this.turns.has(id)) return;
      if (typeof id !== 'string' || !id || id.length > 256 || this.turns.size >= MAX_IDS ||
          !Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger((this.workMs ?? 0) + ms)) {
        this.partialTime = true;
        return;
      }
      this.turns.add(id);
      this.workMs = (this.workMs ?? 0) + ms;
      return;
    }

    // A notification and the stored replacement can arrive in either order.
    // Count distinct IDs across turns. For legacy rows without IDs, count
    // durable replacements, or one notice if no replacement is available.
    if (row.type !== 'compacted' && event !== 'context_compacted') return;
    if (!p || typeof p !== 'object' || Array.isArray(p) || p.success === false || p.error ||
        (p.status && !['complete', 'completed', 'success', 'succeeded'].includes(p.status))) return;
    const stored = row.type === 'compacted';
    const id = p.compaction_id ?? p.id;
    if (typeof id === 'string' && id) {
      const previous = this.compactionIds.get(id);
      if (previous !== undefined) {
        if (!stored || previous !== this.group) return;
      } else {
        if (this.compactionIds.size >= MAX_IDS || id.length > 256) {
          this.partialCount = true;
          return;
        }
        this.identified++;
      }
      this.compactionIds.set(id, stored ? 0 : this.group);
    }
    if (stored) this.durable++;
    const count = Math.max(1, this.durable, this.identified);
    this.compactions += count - this.counted;
    this.counted = count;
  }

  result() {
    return { workMs: this.workMs, partialTime: this.partialTime,
      compactions: this.compactions, partialCount: this.partialCount };
  }
}

module.exports = { SessionActivity };
