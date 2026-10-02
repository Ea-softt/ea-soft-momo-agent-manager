import assert from 'node:assert/strict';
import test from 'node:test';
import { matchedCarrierResult } from '../src/services/carrierResult.ts';

test('only a terminal carrier outcome for the exact pending record can be saved automatically', () => {
  const id = 'EA-20261002-000001';
  assert.equal(matchedCarrierResult({ recordReference: id, outcome: 'SUCCESSFUL' }, id), 'SUCCESSFUL');
  assert.equal(matchedCarrierResult({ recordReference: id, outcome: 'FAILED' }, id), 'FAILED');
  for (const outcome of ['running', 'timed_out', 'pending', 'SUCCESS', '', undefined]) assert.equal(matchedCarrierResult({ recordReference: id, outcome }, id), null);
  assert.equal(matchedCarrierResult({ recordReference: 'EA-20261002-000002', outcome: 'SUCCESSFUL' }, id), null);
  assert.equal(matchedCarrierResult({ outcome: 'FAILED' }, id), null);
});
