'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { estimateSessionCost, pageProof } = require('../../src/electron/contextBar/sessionCost');
const { formatCurrencyFromUsd } = require('../../src/shared/currency');
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const row = (sessionId, costUsd, extra) => ({
  client: 'codex', sessionId, nativeSessionId: id, totalTokens: 200, costUsd, ...extra
});
function device(...rows) {
  return { deviceId:'pc', today:{ sessions:{'codex:root':row('root',60)} },
    allTime:{ sessions:Object.fromEntries(rows.map(r => [r.client + ':' + r.sessionId,r])) } };
}

test('hover costs sum native local pages, excluding parent, child, other clients and daily subtotals', () => {
  const data = device(row('root',3.50),row('page',0.25),row('parent',90,{nativeSessionId:other}),
    row('agent',32,{nativeSessionId:other,parentSessionId:'root'}),row('remote',19,{client:'other'}));
  const proof = pageProof(['page','root']);
  assert.equal(estimateSessionCost(data,'pc',id,'USD',proof),'$3.7500');
  assert.equal(estimateSessionCost(data,'pc',id,'CNY',proof),formatCurrencyFromUsd(3.75,'CNY'));
  assert.equal(estimateSessionCost({deviceId:'pc',periods:{allTime:data.allTime}},'pc',id,'USD',proof),'$3.7500');
  assert.equal(estimateSessionCost(data,'remote',id,'USD'),null);
  assert.equal(estimateSessionCost(data,'pc','', 'USD'),null);
});

test('missing or incomplete prices never imply a free session or an authoritative subtotal', () => {
  for (const value of [undefined,null,NaN,Infinity,-1,'12',0]) {
    assert.equal(estimateSessionCost(device(row('page',value)),'pc',id,'USD',pageProof(['page'])),null);
  }
  for (const extra of [{unpricedTokens:3},{costUsd:0},{usageSource:'codex-dots-local'}]) {
    assert.equal(estimateSessionCost(device(row('first',1),row('next',1,extra)),'pc',id,'USD',pageProof(['first','next'])),null);
  }
  assert.equal(estimateSessionCost(device(row('no-native',3,{nativeSessionId:''})),'pc',id,'USD'),null);
  assert.equal(estimateSessionCost(null,'pc',id,'USD'),null);
  assert.equal(estimateSessionCost(device(row('real',4),row('empty',0,{totalTokens:0})),'pc',id,'USD',pageProof(['real','empty'])),'$4.0000');
});

test('refuses a different page set, WSL mirror or pre-switch record even with the same native ID', () => {
  const ledger = device(row('root',3.5));
  const proof = pageProof(['root']);
  const read = (data, expected=proof, cutoff=0) => estimateSessionCost(data,'pc',id,'USD',expected,cutoff);
  assert.equal(read(ledger),'$3.5000');
  assert.equal(read(ledger,pageProof(['root','missing'])),null);
  assert.equal(read(device(row('root',3.5),row('other-home',3.5))),null);
  assert.equal(read({...ledger,wslStatus:{withData:['codex']}}),null);
  assert.equal(read({...ledger,wslStatus:{withData:['claude']}}),'$3.5000');
  assert.equal(read(ledger,proof,1000),null);
  assert.equal(read({...ledger,updatedAt:new Date(999).toISOString(),receivedAt:new Date(1200).toISOString()},proof,1000),null);
  assert.equal(read({...ledger,updatedAt:new Date(1100).toISOString()},proof,1000),'$3.5000');
});
