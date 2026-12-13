// @ts-check
'use strict';

const { formatCurrencyFromUsd } = require('../../shared/currency');
const { createHash } = require('node:crypto');

/** @param {string[]} keys */
function pageProof(keys) {
  return createHash('sha256').update(JSON.stringify([...keys].sort())).digest('hex');
}

/** @typedef {{client:string, sessionId:string, nativeSessionId?:string, totalTokens:number, costUsd:number, unpricedTokens?:number, usageSource?:string}} Row */
/** @typedef {{sessions?:Record<string,Row>}} Period */

/**
 * Read the local collector's all-time ledger, not a synchronized total or
 * the current context size. Each page is a distinct accounting row. Only
 * the header-derived native identity ties those rows to this conversation.
 * @param {{deviceId:string,allTime?:Period,periods?:{allTime?:Period},updatedAt?:string,wslStatus?:{withData?:string[]}}|null} device
 * @param {string} deviceId
 * @param {string} id
 * @param {string} currency
 * @param {string} proof
 * @param {number} [after]
 */
function estimateSessionCost(device, deviceId, id, currency, proof, after = 0) {
  if (!deviceId || device?.deviceId !== deviceId || !id || !proof) return null;
  // A fresh limits/activity notification can still carry the old usage scan.
  if (after && !(Date.parse(device.updatedAt ?? '') > after)) return null;
  // The combined WSL ledger can merge two copies of one key irreversibly.
  if (device.wslStatus?.withData?.includes('codex')) return null;
  const sessions = (device.allTime ?? device.periods?.allTime)?.sessions;
  if (!sessions) return null;
  const keys = [];
  let usd = 0;
  for (const key in sessions) {
    if (!key.startsWith('codex:') || !Object.hasOwn(sessions, key)) continue;
    const row = sessions[key];
    if (row?.client !== 'codex' || row.nativeSessionId !== id) continue;
    if (key !== 'codex:' + row.sessionId || row.usageSource === 'codex-dots-local') return null;
    keys.push(row.sessionId);
    if (row.totalTokens === 0 && row.costUsd === 0) continue;
    if (!Number.isFinite(row.costUsd) || row.costUsd <= 0 || (row.unpricedTokens ?? 0) > 0) return null;
    usd += row.costUsd;
  }
  if (!Number.isFinite(usd) || usd <= 0 || pageProof(keys) !== proof) return null;
  return formatCurrencyFromUsd(usd, currency);
}

module.exports = { estimateSessionCost, pageProof };
