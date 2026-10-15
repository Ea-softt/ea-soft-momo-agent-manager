import type { MomoTransaction } from '../types/index.ts';

export function summarizeTransactions(transactions: readonly MomoTransaction[], date: string) {
  let cashReceived = 0, cashPaid = 0, airtime = 0, payToAgent = 0, count = 0, commissionWithdrawn = 0;
  for (const tx of transactions) {
    if (tx.status !== 'SUCCESSFUL' || !tx.createdAt.startsWith(date)) continue;
    count++;
    if (tx.transactionType === 'WITHDRAW_COMMISSION') commissionWithdrawn += tx.amountPesewas;
    else if (tx.transactionType === 'CASH_OUT') cashPaid += tx.amountPesewas;
    else cashReceived += tx.amountPesewas;
    if (tx.transactionType === 'AIRTIME') airtime += tx.amountPesewas;
    if (tx.transactionType === 'PAY_TO_AGENT') payToAgent += tx.amountPesewas;
  }
  const cashChange = cashReceived - cashPaid;
  return { cashReceived, cashPaid, airtime, payToAgent, count, cashChange, floatChange: -(cashChange - commissionWithdrawn) };
}
