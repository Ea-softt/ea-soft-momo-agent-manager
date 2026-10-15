import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import initSqlJs from 'sql.js';
import { MomoDatabaseManager } from '../src/database/database.ts';
import type { DatabaseState, StatePersistence } from '../src/database/database.ts';

function memoryStore(): StatePersistence & { state: DatabaseState | null; fail: boolean } {
  return {
    state: null, fail: false,
    async load() { return this.state ? structuredClone(this.state) : null; },
    async save(state) { if (this.fail) throw new Error('Storage full'); this.state = structuredClone(state); }
  };
}
const transaction = { type: 'CASH_IN' as const, customerPhone: '0241234567', amountPesewas: 10001, provider: 'MTN', status: 'SUCCESSFUL' as const, explicitReference: 'EA-20261001-000001' };
test('commission withdrawals credit only float once and corrections preserve cash', async () => {
  const store = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(store);
  const before = manager.getBalance();
  const withdrawal = { ...transaction, type: 'WITHDRAW_COMMISSION' as const, customerPhone: '' };
  const results = await Promise.all([manager.recordTransactionAtomic(withdrawal), manager.recordTransactionAtomic(withdrawal)]);
  assert.equal(results.filter(result => result.success).length, 1);
  const credited = { ...before, floatPesewas: before.floatPesewas + withdrawal.amountPesewas };
  assert.deepEqual(manager.getBalance(), credited);
  const reopened = new MomoDatabaseManager(); await reopened.initialize(store);
  assert.deepEqual(reopened.getBalance(), credited);
  for (const [index, status] of (['FAILED', 'CANCELLED', 'REVERSED'] as const).entries()) {
    assert.equal((await reopened.recordTransactionAtomic({ ...withdrawal, status, explicitReference: `EA-20261001-00000${index + 2}` })).success, true);
    assert.deepEqual(reopened.getBalance(), credited);
  }
  assert.equal((await reopened.updateTransactionStatusAtomic(withdrawal.explicitReference, 'REVERSED')).success, true);
  assert.deepEqual(reopened.getBalance(), before);
  assert.equal((await reopened.updateTransactionStatusAtomic(withdrawal.explicitReference, 'SUCCESSFUL')).success, true);
  assert.deepEqual(reopened.getBalance(), credited);
  assert.equal((await reopened.deleteTransactionAtomic(withdrawal.explicitReference)).success, true);
  assert.deepEqual(reopened.getBalance(), before);
  store.fail = true;
  assert.equal((await reopened.recordTransactionAtomic(withdrawal)).success, false);
  assert.deepEqual(reopened.getBalance(), before);
});

test('successful airtime and agent payments transfer float to physical cash and preserve total capital after reopening', async () => {
  for (const type of ['AIRTIME', 'PAY_TO_AGENT'] as const) {
    const store = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(store);
    const before = manager.getBalance();
    assert.equal((await manager.recordTransactionAtomic({ ...transaction, type })).success, true);
    const after = { cashPesewas: before.cashPesewas + 10001, floatPesewas: before.floatPesewas - 10001 };
    assert.deepEqual(manager.getBalance(), after);
    assert.equal(after.cashPesewas + after.floatPesewas, before.cashPesewas + before.floatPesewas);
    const reopened = new MomoDatabaseManager(); await reopened.initialize(store);
    assert.deepEqual(reopened.getBalance(), after);
    for (const [index, status] of (['FAILED', 'CANCELLED', 'REVERSED'] as const).entries()) {
      assert.equal((await reopened.recordTransactionAtomic({ ...transaction, type, status, explicitReference: `EA-20261001-00000${index + 2}` })).success, true);
      assert.deepEqual(reopened.getBalance(), after);
    }
  }
});

test('new working capital starts at zero and existing recorded balances survive reopening', async () => {
  const store = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(store);
  assert.deepEqual(manager.getBalance(), { cashPesewas: 0, floatPesewas: 0 });
  assert.equal(store.state!.adjustments[0].cashDeltaPesewas, 0);
  await manager.recordTransactionAtomic(transaction);
  const existing = manager.getBalance();
  const reopened = new MomoDatabaseManager(); await reopened.initialize(store);
  assert.deepEqual(reopened.getBalance(), existing);
});

test('daily references restart at one, survive reopen and deletion, and reserve concurrent numbers uniquely', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 4, 12).getTime() });
  const store = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(store);
  assert.deepEqual(await Promise.all([manager.reserveReference(), manager.reserveReference()]), ['EA-20261004-000001', 'EA-20261004-000002']);
  await manager.recordTransactionAtomic({ ...transaction, explicitReference: 'EA-20261004-000016' });
  await manager.deleteTransactionAtomic('EA-20261004-000016');
  const reopened = new MomoDatabaseManager(); await reopened.initialize(store);
  assert.equal(await reopened.reserveReference(), 'EA-20261004-000017');
  context.mock.timers.setTime(new Date(2026, 9, 5, 12).getTime());
  assert.equal(await reopened.reserveReference(), 'EA-20261005-000001');
  assert.equal((await reopened.recordTransactionAtomic({ ...transaction, explicitReference: undefined })).transaction?.reference, 'EA-20261005-000002');
  const restored = new MomoDatabaseManager(); await restored.initialize(memoryStore());
  await restored.restoreBackupAtomic(JSON.parse(reopened.exportFullBackupJson()), 'OVERWRITE');
  context.mock.timers.setTime(new Date(2026, 9, 4, 12).getTime());
  assert.equal(restored.createReference(), 'EA-20261004-000018');
});

test('daily numbering migrates from existing references rather than all-time transaction count', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 5, 12).getTime() });
  const store = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(store);
  await manager.recordTransactionAtomic(transaction);
  assert.equal(manager.createReference(), 'EA-20261005-000001');
  await manager.recordTransactionAtomic({ ...transaction, explicitReference: 'EA-20261005-000005' });
  delete store.state!.settings['reference_sequence_EA-20261005-'];
  const reopened = new MomoDatabaseManager(); await reopened.initialize(store);
  assert.equal(reopened.createReference(), 'EA-20261005-000006');
});

test('all payment types apply and reverse their cash and float effects exactly once when editing or deleting', async () => {
  for (const type of ['CASH_IN', 'CASH_OUT', 'PAY_TO_AGENT', 'AIRTIME'] as const) {
    const manager = new MomoDatabaseManager(); const store = memoryStore(); await manager.initialize(store);
    const before = manager.getBalance();
    const tx = (await manager.recordTransactionAtomic({ ...transaction, type, status: 'FAILED' })).transaction!;
    assert.deepEqual(manager.getBalance(), before);
    assert.equal((await manager.updateTransactionStatusAtomic(tx.reference, 'SUCCESSFUL')).success, true);
    const delta = type === 'CASH_OUT' ? -transaction.amountPesewas : transaction.amountPesewas;
    const after = { cashPesewas: before.cashPesewas + delta, floatPesewas: before.floatPesewas - delta };
    assert.deepEqual(manager.getBalance(), after);
    await manager.updateTransactionStatusAtomic(tx.reference, 'SUCCESSFUL');
    assert.deepEqual(manager.getBalance(), after);
    await manager.updateTransactionStatusAtomic(tx.reference, 'FAILED');
    assert.deepEqual(manager.getBalance(), before);
    await manager.updateTransactionStatusAtomic(tx.reference, 'SUCCESSFUL');
    const reopened = new MomoDatabaseManager(); await reopened.initialize(store);
    assert.equal((await reopened.deleteTransactionAtomic(tx.reference)).success, true);
    assert.deepEqual(reopened.getBalance(), before);
    assert.equal(reopened.getAllTransactions().length, 0);
    assert.equal((await reopened.deleteTransactionAtomic(tx.reference)).success, false);
    assert.deepEqual(reopened.getBalance(), before);
    assert.match(reopened.getLedger()[0].description, /Deleted/);
  }
});

test('failed database saves roll back history edits and deletions together with their balances', async () => {
  const store = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(store);
  await manager.recordTransactionAtomic(transaction);
  const balance = manager.getBalance(); const ledger = manager.getLedger(); store.fail = true;
  assert.equal((await manager.updateTransactionStatusAtomic(transaction.explicitReference, 'FAILED')).success, false);
  assert.equal((await manager.deleteTransactionAtomic(transaction.explicitReference)).success, false);
  assert.equal(manager.getAllTransactions()[0].status, 'SUCCESSFUL');
  assert.deepEqual(manager.getBalance(), balance); assert.deepEqual(manager.getLedger(), ledger);
  store.fail = false;
  await Promise.all([manager.updateTransactionStatusAtomic(transaction.explicitReference, 'FAILED'), manager.updateTransactionStatusAtomic(transaction.explicitReference, 'FAILED')]);
  assert.deepEqual(manager.getBalance(), { cashPesewas: balance.cashPesewas - 10001, floatPesewas: balance.floatPesewas + 10001 });
});

test('invalid customer numbers cannot save a transaction or change balances', async () => {
  const manager = new MomoDatabaseManager(); await manager.initialize(memoryStore());
  const balance = manager.getBalance();
  for (const customerPhone of ['024123456', '02412345678', '2412345670', '024123456x']) {
    const result = await manager.recordTransactionAtomic({ ...transaction, customerPhone });
    assert.equal(result.success, false);
    assert.match(result.error!, /10 digits/);
  }
  assert.deepEqual(manager.getBalance(), balance);
  assert.equal(manager.getAllTransactions().length, 0);
});
test('existing international-format drafts save as ten-digit local numbers without losing leading zeros', async () => {
  const manager = new MomoDatabaseManager(); await manager.initialize(memoryStore());
  const result = await manager.recordTransactionAtomic({ ...transaction, customerPhone: '+233 24 123 0007', ussdReference: '0007' });
  assert.equal(result.success, true);
  assert.equal(result.transaction?.customerPhone, '0241230007');
  assert.equal(result.transaction?.ussdReference, '0007');
});

const agentProfile = { agentName: 'Agent Test', companyName: 'Test Company', storeName: 'Main Branch', agentPhone: '+233241234567', agentId: 'MTN-001', companyAddress: 'Accra', email: 'agent@example.com' };
test('company and phone alone complete setup without removed personal or merchant fields', async () => {
  const manager = new MomoDatabaseManager(); await manager.initialize(memoryStore());
  await manager.setAgentProfile({ agentName: '', companyName: 'Test Company', storeName: '', agentPhone: '0241234567', agentId: '', companyAddress: '', email: '' });
  assert.equal(manager.getSettings().isAgentProfileCompleted, true);
  assert.equal(manager.getSettings().companyName, 'Test Company');
  assert.equal(manager.getSettings().email, '');
});
test('agent and company details save atomically, survive reload and backup, and preserve transactions and balances', async () => {
  const storage = memoryStore(); const manager = new MomoDatabaseManager();
  await manager.initialize(storage); await manager.recordTransactionAtomic(transaction);
  const balance = manager.getBalance();
  await manager.setAgentProfile(agentProfile);
  const reopened = new MomoDatabaseManager(); await reopened.initialize(storage);
  assert.equal(reopened.getSettings().companyName, 'Test Company');
  assert.equal(reopened.getSettings().agentPhone, '0241234567');
  assert.equal(reopened.getSettings().isAgentProfileCompleted, true);
  assert.deepEqual(reopened.getBalance(), balance);
  assert.equal(reopened.getAllTransactions().length, 1);
  const backup = JSON.parse(reopened.exportFullBackupJson());
  const restored = new MomoDatabaseManager(); await restored.initialize(memoryStore());
  assert.equal((await restored.restoreBackupAtomic(backup, 'OVERWRITE')).success, true);
  assert.equal(restored.getSettings().companyName, 'Test Company');
  assert.equal(restored.getSettings().agentId, 'MTN-001');
  assert.equal(restored.getSettings().isAgentProfileCompleted, true);
  assert.equal(backup.settings.password, undefined);
});
test('invalid or uncommitted profiles cannot mark setup complete or change existing details', async () => {
  const storage = memoryStore(); const manager = new MomoDatabaseManager(); await manager.initialize(storage);
  assert.throws(() => manager.setAgentProfile({ ...agentProfile, companyName: '' }), /company name/);
  assert.throws(() => manager.setAgentProfile({ ...agentProfile, agentPhone: '1234' }), /valid Ghana/);
  assert.throws(() => manager.setAgentProfile({ ...agentProfile, email: 'invalid' }), /email/);
  storage.fail = true;
  await assert.rejects(manager.setAgentProfile(agentProfile), /Storage full/);
  assert.equal(manager.getSettings().isAgentProfileCompleted, false);
  assert.equal(manager.getSettings().companyName, '');
});

test('saved customer numbers survive reload, deduplicate aliases, and do not change balances', async () => {
  const store = memoryStore();
  const manager = new MomoDatabaseManager();
  await manager.initialize(store);
  const initial = manager.getBalance();
  await manager.rememberCustomerNumber('+233 24 123 0007');
  await manager.rememberCustomerNumber('0241230007');
  await manager.rememberCustomerNumber('0201234567');
  await manager.rememberCustomerNumber('1234');
  assert.deepEqual(manager.getSavedCustomerNumbers(), ['0201234567', '0241230007']);
  assert.deepEqual(manager.getBalance(), initial);
  assert.equal(manager.getAllTransactions().length, 0);
  const reloaded = new MomoDatabaseManager();
  await reloaded.initialize(store);
  assert.deepEqual(reloaded.getSavedCustomerNumbers(), manager.getSavedCustomerNumbers());
  store.fail = true;
  await assert.rejects(reloaded.rememberCustomerNumber('0551234567'));
  assert.deepEqual(reloaded.getSavedCustomerNumbers(), ['0201234567', '0241230007']);
});

test('existing transaction customers appear without importing or saving them again', async () => {
  const manager = new MomoDatabaseManager();
  await manager.initialize(memoryStore());
  await manager.recordTransactionAtomic(transaction);
  assert.deepEqual(manager.getSavedCustomerNumbers(), ['0241234567']);
});

test('last-four-digit USSD references persist and can repeat under unique record IDs', async () => {
  const store = memoryStore();
  const manager = new MomoDatabaseManager();
  await manager.initialize(store);
  const params = { ...transaction, customerPhone: '0241230007', ussdReference: '0007' };
  assert.equal((await manager.recordTransactionAtomic(params)).success, true);
  assert.equal((await manager.recordTransactionAtomic({ ...params, explicitReference: 'EA-20261001-000002' })).success, true);
  const reloaded = new MomoDatabaseManager();
  await reloaded.initialize(store);
  assert.deepEqual(reloaded.getAllTransactions().map(tx => tx.ussdReference), ['0007', '0007']);
  assert.equal((await manager.recordTransactionAtomic({ ...params, ussdReference: '1234', explicitReference: 'EA-20261001-000003' })).success, false);
});

test('a failed commit changes neither visible balances nor transactions; the same reference can be saved again', async () => {
  const store = memoryStore();
  const manager = new MomoDatabaseManager();
  await manager.initialize(store);
  const initial = manager.getBalance();
  store.fail = true;
  assert.equal((await manager.recordTransactionAtomic(transaction)).success, false);
  assert.deepEqual(manager.getBalance(), initial);
  assert.equal(manager.getAllTransactions().length, 0);
  store.fail = false;
  assert.equal((await manager.recordTransactionAtomic(transaction)).success, true);
  assert.equal(manager.getAllTransactions()[0].reference, transaction.explicitReference);
  assert.deepEqual(manager.getBalance(), { cashPesewas: initial.cashPesewas + 10001, floatPesewas: initial.floatPesewas - 10001 });
  const reloaded = new MomoDatabaseManager();
  await reloaded.initialize(store);
  assert.deepEqual(reloaded.getBalance(), manager.getBalance());
  assert.equal((await reloaded.recordTransactionAtomic(transaction)).success, false);
});

test('queued duplicate saves commit once and failed USSD records do not change balances', async () => {
  const manager = new MomoDatabaseManager();
  await manager.initialize(memoryStore());
  const results = await Promise.all([manager.recordTransactionAtomic(transaction), manager.recordTransactionAtomic(transaction)]);
  assert.equal(results.filter(result => result.success).length, 1);
  const balance = manager.getBalance();
  await manager.recordTransactionAtomic({ ...transaction, explicitReference: 'EA-20261001-000002', status: 'FAILED' });
  assert.deepEqual(manager.getBalance(), balance);
});

test('legacy data is removed only after a successful SQLite migration', async () => {
  const seeded = memoryStore();
  const previous = new MomoDatabaseManager();
  await previous.initialize(seeded);
  await previous.recordTransactionAtomic(transaction);
  let old = JSON.stringify(seeded.state);
  const storage = { getItem: () => old, removeItem: () => { old = ''; } };
  const store = memoryStore(); store.migratesLegacy = true; store.fail = true;
  const manager = new MomoDatabaseManager();
  await assert.rejects(manager.initialize(store, storage));
  assert.ok(old);
  store.fail = false;
  await manager.initialize(store, storage);
  assert.equal(old, '');
  assert.equal(manager.getAllTransactions()[0].reference, transaction.explicitReference);
});

test('the native SQLite schema rejects duplicate references and rolls back partial writes', async () => {
  const SQL = await initSqlJs();
  const database = new SQL.Database();
  database.run(readFileSync(new URL('../android/app/src/main/assets/database-schema.sql', import.meta.url), 'utf8'));
  database.run("INSERT INTO settings VALUES ('physical_cash_pesewas', '200000')");
  database.run("INSERT INTO transactions VALUES (0, 'EA-20261001-000001', 10001, 'SUCCESSFUL', '{}')");
  database.run('BEGIN');
  database.run("UPDATE settings SET value = '210001' WHERE key = 'physical_cash_pesewas'");
  assert.throws(() => database.run("INSERT INTO transactions VALUES (1, 'EA-20261001-000001', 10001, 'SUCCESSFUL', '{}')"));
  database.run('ROLLBACK');
  assert.equal(database.exec('SELECT value FROM settings')[0].values[0][0], '200000');
  assert.equal(database.exec('SELECT COUNT(*) FROM transactions')[0].values[0][0], 1);
  assert.throws(() => database.run("INSERT INTO transactions VALUES (1, 'BAD', 1.5, 'SUCCESSFUL', '{}')"));
  const bytes = database.export();
  assert.equal(new TextDecoder().decode(bytes.slice(0, 15)), 'SQLite format 3');
  const reopened = new SQL.Database(bytes);
  assert.equal(reopened.exec('SELECT reference FROM transactions')[0].values[0][0], transaction.explicitReference);
  reopened.close(); database.close();
});

test('uncommitted financial data stays invisible until the save completes', async () => {
  const store = memoryStore();
  const manager = new MomoDatabaseManager();
  await manager.initialize(store);
  const initial = manager.getBalance();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const save = store.save.bind(store);
  store.save = async state => { await gate; await save(state); };
  const pending = manager.recordTransactionAtomic(transaction);
  await Promise.resolve();
  assert.deepEqual(manager.getBalance(), initial);
  assert.equal(manager.getAllTransactions().length, 0);
  release();
  assert.equal((await pending).success, true);
  assert.equal(manager.getAllTransactions().length, 1);
});
