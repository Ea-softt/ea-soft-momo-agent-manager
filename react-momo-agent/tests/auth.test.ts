import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalAuth } from '../src/services/localAuth.ts';

function store() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}
const account = { phone: '0241234567', password: 'Agent-test-password-2026!' };
test('login stores a salted password hash, locks on restart/logout, and never enables fake biometrics', async () => {
  const storage = store();
  const auth = new LocalAuth(storage);
  assert.equal((await auth.getStatus()).configured, false);
  assert.equal((await auth.createAccount(account)).authenticated, true);
  assert.ok(![...storage.values.values()].join('').includes(account.password));
  const credential = JSON.parse([...storage.values.values()][0]);
  assert.equal(Buffer.from(credential.salt, 'base64').length, 32);
  assert.equal(Buffer.from(credential.hash, 'base64').length, 32);
  await assert.rejects(auth.createAccount(account), /already exists/);
  assert.equal((await auth.signOut()).authenticated, false);
  const restarted = new LocalAuth(storage);
  assert.equal((await restarted.getStatus()).authenticated, false);
  assert.equal((await restarted.getStatus()).biometricAvailable, false);
  await assert.rejects(restarted.signIn({ ...account, password: 'Wrong-password' }), /incorrect/);
  assert.equal((await restarted.getStatus()).authenticated, false);
  assert.equal((await restarted.signIn(account)).authenticated, true);
});
test('incorrect phone numbers cannot unlock an account and attempt limits survive restart', async () => {
  const storage = store();
  const auth = new LocalAuth(storage);
  await auth.createAccount(account); await auth.signOut();
  for (let attempt = 0; attempt < 5; attempt++) {
    await assert.rejects(auth.signIn({ ...account, phone: '0249999999' }), /incorrect/);
  }
  assert.equal((await auth.getStatus()).authenticated, false);
  await assert.rejects(new LocalAuth(storage).signIn(account), /Too many attempts/);
});
test('invalid accounts and failed credential writes do not unlock records', async () => {
  const storage = store(); const auth = new LocalAuth(storage);
  await assert.rejects(auth.createAccount({ ...account, phone: '1234' }), /valid Ghana/);
  await assert.rejects(auth.createAccount({ ...account, password: '1234' }), /8 to 128/);
  assert.equal((await auth.getStatus()).configured, false);
  const broken = new LocalAuth({ getItem: () => null, setItem: () => { throw new Error('Storage full'); } });
  await assert.rejects(broken.createAccount(account), /Storage full/);
  assert.equal((await broken.getStatus()).authenticated, false);
});
