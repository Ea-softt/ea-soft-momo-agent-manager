import assert from 'node:assert/strict';
import test from 'node:test';
import type { MomoTransaction, TransactionType, TransactionStatus } from '../src/types/index.ts';
import { summarizeTransactions } from '../src/utils/transactionSummary.ts';

function transaction(transactionType: TransactionType, amountPesewas: number, status: TransactionStatus = 'SUCCESSFUL', date = '2026-10-07'): MomoTransaction {
  return {
    id: 1, reference: 'EA-20261007-000001', customerPhone: '0241234567', provider: 'MTN',
    transactionType, amountPesewas, status, feePesewas: 0, commissionPesewas: 0,
    createdAt: `${date}T12:00:00.000Z`, updatedAt: `${date}T12:00:00.000Z`
  };
}

test('commission withdrawals increase summary float without being counted as cash received', () => {
  const summary = summarizeTransactions([
    transaction('CASH_IN', 10000), transaction('WITHDRAW_COMMISSION', 2500),
    transaction('WITHDRAW_COMMISSION', 99999, 'FAILED'),
    transaction('WITHDRAW_COMMISSION', 99999, 'SUCCESSFUL', '2026-10-06')
  ], '2026-10-07');
  assert.equal(summary.cashReceived, 10000);
  assert.equal(summary.cashPaid, 0);
  assert.equal(summary.cashChange, 10000);
  assert.equal(summary.floatChange, -7500);
  assert.equal(summary.count, 2);
});

test('daily summary includes airtime and agent payments in cash received and opposite float movement', () => {
  const summary = summarizeTransactions([
    transaction('CASH_IN', 10000), transaction('CASH_OUT', 4000),
    transaction('AIRTIME', 2500), transaction('PAY_TO_AGENT', 15000),
    transaction('AIRTIME', 99999, 'FAILED'), transaction('PAY_TO_AGENT', 99999, 'CANCELLED'),
    transaction('AIRTIME', 99999, 'REVERSED'), transaction('PAY_TO_AGENT', 99999, 'SUCCESSFUL', '2026-10-06')
  ], '2026-10-07');
  assert.deepEqual(summary, {
    cashReceived: 27500, cashPaid: 4000, airtime: 2500, payToAgent: 15000,
    count: 4, cashChange: 23500, floatChange: -23500
  });
  assert.equal(summary.cashChange + summary.floatChange, 0);
});

test('cash-out exceeding receipts increases float, and days without successful transactions have no movement', () => {
  const transactions = [transaction('CASH_OUT', 10000), transaction('AIRTIME', 2500)];
  const summary = summarizeTransactions(transactions, '2026-10-07');
  assert.equal(summary.cashChange, -7500);
  assert.equal(summary.floatChange, 7500);
  assert.deepEqual(summarizeTransactions(transactions, '2026-10-08'), {
    cashReceived: 0, cashPaid: 0, airtime: 0, payToAgent: 0, count: 0, cashChange: 0, floatChange: -0
  });
});
