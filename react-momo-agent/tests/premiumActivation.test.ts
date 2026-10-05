import assert from 'node:assert/strict';
import test from 'node:test';
import { activateWithLogin } from '../src/services/premiumActivation.ts';

test('new phone-only setup registers without an email and recovers an existing account on reinstall', async () => {
  const calls: unknown[][] = [];
  const credential = { password: 'example-password', register: true };
  const existing = { expiresAt: 12345 };
  const value = await activateWithLogin('0241234567', credential, async (...args) => {
    calls.push(args);
    if (args[3]) throw Object.assign(new Error('Account already exists'), { status: 409 });
    return existing;
  });
  assert.equal(value, existing);
  assert.deepEqual(calls, [['0241234567', 'example-password', undefined, true], ['0241234567', 'example-password']]);
});

test('first activation uses the submitted agent password and receipt email once', async () => {
  const calls: unknown[][] = [];
  const value = await activateWithLogin('0241234567', { password: 'example-password', email: 'agent@example.com' }, async (...args) => {
    calls.push(args); return { expiresAt: 12345 };
  });
  assert.deepEqual(calls, [['0241234567', 'example-password', 'agent@example.com']]);
  assert.deepEqual(value, { expiresAt: 12345 });
});
test('reinstall signs into the original server account when registration conflicts', async () => {
  const calls: unknown[][] = [];
  const original = { expiresAt: 12345 };
  const value = await activateWithLogin('0241234567', { password: 'example-password', email: 'agent@example.com' }, async (...args) => {
    calls.push(args);
    if (args[2]) throw Object.assign(new Error('Account already exists.'), { status: 409 });
    return original;
  });
  assert.equal(value, original);
  assert.deepEqual(calls[1], ['0241234567', 'example-password']);
});
test('network failures and authentication failures never create another account or trial', async () => {
  for (const status of [400, 401, 500, undefined]) {
    let calls = 0;
    const error = Object.assign(new Error('Could not activate'), { status });
    await assert.rejects(activateWithLogin('0241234567', { password: 'example-password', email: 'agent@example.com' }, async () => { calls++; throw error; }), error);
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(activateWithLogin('0241234567', { password: 'example-password' }, async () => {
    calls++; throw Object.assign(new Error('Wrong original password'), { status: 401 });
  }), /original password/);
  assert.equal(calls, 1);
});
