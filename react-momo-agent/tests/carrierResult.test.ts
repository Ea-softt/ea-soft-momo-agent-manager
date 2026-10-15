import assert from 'node:assert/strict';
import test from 'node:test';
import { matchedCarrierResult } from '../src/services/carrierResult.ts';
import { readPending, savePending } from '../src/services/pendingTransaction.ts';

test('financial service drafts survive restart and correlate only their own terminal result', () => {
  let saved = '';
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
  for (const type of ['PAY_TO_AGENT', 'AIRTIME', 'WITHDRAW_COMMISSION'] as const) {
    const pending = { type, phone: type === 'WITHDRAW_COMMISSION' ? '' : '0241234567', amountPesewas: 550, provider: 'MTN', reference: 'EA-20261005-000001', ussdStarted: true };
    savePending(storage, pending);
    assert.deepEqual(readPending(storage), pending);
    assert.equal(matchedCarrierResult({ recordReference: pending.reference, outcome: 'SUCCESSFUL' }, readPending(storage)!.reference), 'SUCCESSFUL');
    assert.equal(matchedCarrierResult({ recordReference: 'EA-20261005-000002', outcome: 'SUCCESSFUL' }, pending.reference), null);
  }
});

test('only a terminal carrier outcome for the exact pending record can be saved automatically', () => {
  const id = 'EA-20261002-000001';
  assert.equal(matchedCarrierResult({ recordReference: id, outcome: 'SUCCESSFUL' }, id), 'SUCCESSFUL');
  assert.equal(matchedCarrierResult({ recordReference: id, outcome: 'FAILED' }, id), 'FAILED');
  for (const outcome of ['running', 'timed_out', 'pending', 'SUCCESS', '', undefined]) assert.equal(matchedCarrierResult({ recordReference: id, outcome }, id), null);
  assert.equal(matchedCarrierResult({ recordReference: 'EA-20261002-000002', outcome: 'SUCCESSFUL' }, id), null);
  assert.equal(matchedCarrierResult({ outcome: 'FAILED' }, id), null);
});
