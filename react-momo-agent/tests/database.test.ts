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
