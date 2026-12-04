import assert from 'node:assert/strict';
import test from 'node:test';
import { MomoDatabaseManager } from '../src/database/database.ts';
import { parseMomoSms } from '../src/services/smsParsers.ts';

function memoryPersistence(initialState: any = null) {
  let saved: any = initialState;
  return {
    async load() { return saved; },
    async save(state: any) { saved = structuredClone(state); },
    get saved() { return saved; }
  };
}

test('SMS-detected transactions save to SQLite with all extracted fields and prevent duplicates', async () => {
  const db = new MomoDatabaseManager();
  await db.initialize(memoryPersistence());

  const sms = 'You have received GH₵500.00 from Kwame Mensah (024XXXXXXX) on 26/11/2026 at 4:33 PM. Transaction ID: M123456789. New wallet balance: GH₵2,500.00.';
  const parsed = parseMomoSms('MobileMoney', sms);
  assert.ok(parsed);

  const first = await db.recordSmsTransactionAtomic({
    type: parsed.transactionType,
    customerPhone: parsed.customerPhone,
    customerName: parsed.customerName,
    amountPesewas: parsed.amountPesewas,
    provider: parsed.provider,
    networkLabel: parsed.networkLabel,
    smsTransactionLabel: parsed.smsTransactionLabel,
    externalTransactionId: parsed.externalTransactionId,
    smsDate: parsed.smsDate,
    smsTime: parsed.smsTime,
    walletBalancePesewas: parsed.walletBalancePesewas,
    rawSmsBody: parsed.rawBody,
    notes: `Auto-detected from ${parsed.networkLabel} SMS`
  });

  assert.equal(first.success, true);
  assert.ok(first.transaction);
  assert.equal(first.transaction.rawSmsBody, sms);
  assert.equal(first.transaction.customerName, 'Kwame Mensah');
  assert.equal(first.transaction.customerPhone, '024XXXXXXX');
  assert.equal(first.transaction.externalTransactionId, 'M123456789');
  assert.equal(first.transaction.smsDate, '26/11/2026');
  assert.equal(first.transaction.smsTime, '4:33 PM');
  assert.equal(first.transaction.walletBalancePesewas, 250000);
  assert.equal(first.transaction.networkLabel, 'MTN MoMo');
  assert.equal(first.transaction.source, 'SMS');

  // Cash received = CASH_OUT: float +500.00, cash -500.00
  const balance = db.getBalance();
  assert.equal(balance.floatPesewas, 50000);
  assert.equal(balance.cashPesewas, -50000);

  // Duplicate externalTransactionId must be rejected without changing balances
  const duplicate = await db.recordSmsTransactionAtomic({
    type: parsed.transactionType,
    customerPhone: parsed.customerPhone,
    customerName: parsed.customerName,
    amountPesewas: parsed.amountPesewas,
    provider: parsed.provider,
    externalTransactionId: 'm123456789'
  });
  assert.equal(duplicate.success, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(db.getAllTransactions().length, 1);
  assert.equal(db.getBalance().floatPesewas, 50000);
});
test('SMS received after carrier confirmation enriches the existing transaction', async () => {
  const db = new MomoDatabaseManager();
  await db.initialize(memoryPersistence());

  const carrier = await db.recordTransactionAtomic({
    type: 'CASH_OUT',
    customerPhone: '0241234567',
    amountPesewas: 50000,
    provider: 'MTN',
    status: 'SUCCESSFUL',
    explicitReference: 'EA-20261204-000001'
  });
  assert.equal(carrier.success, true);

  const sms = await db.recordSmsTransactionAtomic({
    type: 'CASH_IN',
    customerPhone: '0241234567',
    amountPesewas: 50000,
    provider: 'MTN',
    externalTransactionId: 'M123456789',
    walletBalancePesewas: 250000,
    rawSmsBody: 'Cash received SMS'
  });

  assert.equal(sms.success, true);
  assert.equal(db.getAllTransactions().length, 1);
  assert.equal(sms.transaction?.reference, 'EA-20261204-000001');
  assert.equal(sms.transaction?.customerPhone, '0241234567');
  assert.equal(sms.transaction?.externalTransactionId, 'M123456789');
  assert.equal(sms.transaction?.walletBalancePesewas, 250000);
  assert.equal(db.getBalance().cashPesewas, -50000);
  assert.equal(db.getBalance().floatPesewas, 50000);
});

test('carrier confirmation joins an SMS-first transaction without applying balances twice', async () => {
  const db = new MomoDatabaseManager();
  await db.initialize(memoryPersistence());
  const reference = await db.reserveReference();

  const sms = await db.recordSmsTransactionAtomic({
    type: 'CASH_IN',
    customerPhone: '0241234567',
    amountPesewas: 50000,
    provider: 'MTN',
    externalTransactionId: 'M123456789',
    rawSmsBody: 'Cash received SMS',
    reference
  });
  assert.equal(sms.success, true);

  const carrier = await db.recordTransactionAtomic({
    type: 'CASH_OUT',
    customerPhone: '0241234567',
    amountPesewas: 50000,
    provider: 'MTN',
    status: 'SUCCESSFUL',
    explicitReference: reference
  });

  assert.equal(carrier.success, true);
  assert.equal(db.getAllTransactions().length, 1);
  assert.equal(carrier.transaction?.reference, reference);
  assert.equal(carrier.transaction?.transactionType, 'CASH_IN');
  assert.equal(carrier.transaction?.externalTransactionId, 'M123456789');
  assert.equal(db.getBalance().cashPesewas, 50000);
  assert.equal(db.getBalance().floatPesewas, -50000);
});

test('startup removes a previously saved SMS/carrier duplicate and corrects its balance effect', async () => {
  const createdAt = new Date().toISOString();
  const smsReference = 'EA-20261204-000002';
  const carrierReference = 'EA-20261204-000001';
  const transaction = {
    transactionType: 'CASH_OUT' as const,
    customerPhone: '0241234567',
    amountPesewas: 50000,
    feePesewas: 0,
    commissionPesewas: 0,
    status: 'SUCCESSFUL' as const,
    provider: 'MTN',
    createdAt,
    updatedAt: createdAt
  };
  const db = new MomoDatabaseManager();
  const persistence = memoryPersistence({
    settings: { physical_cash_pesewas: '0', momo_float_pesewas: '0' },
    transactions: [
      { ...transaction, id: 1, reference: smsReference, source: 'SMS' as const, externalTransactionId: 'M123456789' },
      { ...transaction, id: 2, reference: carrierReference, transactionType: 'CASH_IN' as const }
    ],
    adjustments: [],
    closings: [],
    ledger: [
      {
        id: 1, entryType: 'TRANSACTION' as const, reference: smsReference,
        cashBeforePesewas: 0, cashAfterPesewas: -50000, floatBeforePesewas: 0,
        floatAfterPesewas: 50000, description: 'SMS transaction', timestamp: createdAt
      },
      {
        id: 2, entryType: 'TRANSACTION' as const, reference: carrierReference,
        cashBeforePesewas: -50000, cashAfterPesewas: 0, floatBeforePesewas: 50000,
        floatAfterPesewas: 0, description: 'Carrier transaction', timestamp: createdAt
      }
    ]
  });

  await db.initialize(persistence);

  assert.equal(db.getAllTransactions().length, 1);
  assert.equal(db.getAllTransactions()[0].source, 'SMS');
  assert.equal(db.getAllTransactions()[0].reference, carrierReference);
  assert.equal(db.getBalance().cashPesewas, -50000);
  assert.equal(db.getBalance().floatPesewas, 50000);
  assert.equal(persistence.saved.ledger.length, 1);
  assert.equal(persistence.saved.ledger[0].reference, carrierReference);
});
