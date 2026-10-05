import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BillingStore, DAY, MONTH, verifyWebhook } from './billing.mjs';
import { createBillingServer } from './server.mjs';
import { once } from 'node:events';

const identity = { phone: '0241234567', email: 'agent@example.com', password: 'secure-test-password', deviceId: 'a'.repeat(64) };
test('paid password recovery requires the previously linked phone and verified payment; retries never renew twice', async () => {
  const f = fixture();
  try {
    const original = await f.store.register(identity);
    await assert.rejects(f.store.startRecovery({ ...identity, deviceId: 'b'.repeat(64) }, 'https://billing.example.com/payment/return'), error => error.status === 403);
    await assert.rejects(f.store.startRecovery({ ...identity, phone: '0201234567' }, 'https://billing.example.com/payment/return'), error => error.status === 403);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM payments').get().count, 0);
    const checkout = await f.store.startRecovery(identity, 'https://billing.example.com/payment/return');
    const options = { phone: identity.phone, deviceId: identity.deviceId, recoveryToken: checkout.recoveryToken, newPassword: 'my-new-password' };
    assert.notEqual(f.store.db.prepare('SELECT token_hash FROM recovery_sessions').get().token_hash, checkout.recoveryToken);
    for (const status of ['pending', 'failed', 'abandoned', 'reversed']) {
      f.setResponse(f.payment({ status }));
      assert.equal((await f.store.verifyRecovery(options)).paid, false);
      await assert.rejects(f.store.completeRecovery(options), error => error.status === 402);
    }
    const unchanged = await f.store.login(identity);
    assert.equal(unchanged.access.expiresAt, original.access.expiresAt);
    f.setResponse(f.payment({ amount: 1 }));
    await assert.rejects(f.store.completeRecovery(options), error => error.status === 422);
    f.setResponse(f.payment());
    assert.equal((await f.store.verifyRecovery(options)).paid, true);
    const reset = await f.store.completeRecovery(options);
    assert.equal(reset.recovered, true);
    assert.equal(reset.access.trialEndsAt, original.access.trialEndsAt);
    assert.equal(reset.access.expiresAt, original.access.expiresAt + MONTH);
    assert.throws(() => f.store.authenticate(original.token), error => error.status === 401);
    await assert.rejects(f.store.login(identity), error => error.status === 401);
    assert.equal((await f.store.login({ ...identity, password: options.newPassword })).access.expiresAt, reset.access.expiresAt);
    const retry = await f.store.completeRecovery(options);
    assert.equal(retry.access.expiresAt, reset.access.expiresAt);
    await assert.rejects(f.store.completeRecovery({ ...options, newPassword: 'different-password' }), error => error.status === 409);
    await assert.rejects(f.store.completeRecovery({ ...options, deviceId: 'b'.repeat(64) }), error => error.status === 403);
    await assert.rejects(f.store.completeRecovery({ ...options, phone: '0201234567' }), error => error.status === 403);
  } finally { f.store.close(); }
});
test('recovery proofs expire, and a login alone cannot enable recovery from an unrelated device', async () => {
  const f = fixture();
  try {
    const account = await f.store.register(identity);
    const checkout = await f.store.startRecovery(identity, 'https://billing.example.com/payment/return');
    f.advance(2);
    await assert.rejects(f.store.verifyRecovery({ ...identity, recoveryToken: checkout.recoveryToken }), error => error.status === 410);
    const id = f.store.authenticate(account.token);
    assert.equal(f.store.access(id).expiresAt, account.access.expiresAt);
    await assert.rejects(f.store.startRecovery({ ...identity, deviceId: 'c'.repeat(64) }, 'https://billing.example.com/payment/return'), error => error.status === 403);
    await f.store.login({ ...identity, deviceId: 'c'.repeat(64) });
    assert.ok((await f.store.startRecovery({ ...identity, deviceId: 'c'.repeat(64) }, 'https://billing.example.com/payment/return')).recoveryToken);
  } finally { f.store.close(); }
});
test('clearing phone storage and changing number cannot restart its trial, including after server restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-device-trial-'));
  const path = join(dir, 'billing.sqlite');
  let store;
  try {
    const f = fixture(path); store = f.store;
    const first = await store.register(identity);
    f.advance(20);
    const changed = await store.register({ ...identity, phone: '0201234567', email: 'changed@example.com' });
    assert.equal(changed.access.expiresAt, first.access.expiresAt);
    assert.equal(changed.access.expiresAt - changed.access.serverNow, 10 * DAY);
    store.close(); const restarted = fixture(path); store = restarted.store; restarted.advance(40);
    const expired = await store.register({ ...identity, phone: '0271234567', email: 'again@example.com' });
    assert.equal(expired.access.expiresAt, first.access.expiresAt);
    assert.equal(expired.access.active, false);
    const another = await store.register({ ...identity, phone: '0261234567', email: 'new-device@example.com', deviceId: 'c'.repeat(64) });
    assert.equal(another.access.expiresAt - another.access.serverNow, MONTH);
    const id = store.authenticate(expired.token);
    const order = await store.checkout(id, 'https://billing.example.com/payment/return');
    restarted.setResponse(restarted.payment());
    assert.equal((await store.verify(order.reference, id)).expiresAt - expired.access.serverNow, MONTH);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM trial_devices').get().count, 2);
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('existing account device enrollment uses original trial dates and preserves paid access', async () => {
  const f = fixture();
  try {
    const original = await f.store.register(identity), id = f.store.authenticate(original.token);
    const order = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    f.setResponse(f.payment()); const paid = await f.store.verify(order.reference, id);
    // Simulate an account from an older release with no recorded device identity.
    f.store.db.prepare('DELETE FROM trial_devices').run(); f.advance(40);
    const bound = f.store.bindDevice(id, identity.deviceId);
    assert.equal(bound.expiresAt, paid.expiresAt);
    const changed = await f.store.register({ ...identity, phone: '0201234567', email: 'changed@example.com' });
    assert.equal(changed.access.trialEndsAt, original.access.trialEndsAt);
    assert.equal(changed.access.active, false);
    assert.notEqual(changed.access.expiresAt, paid.expiresAt);
  } finally { f.store.close(); }
});
test('registration rejects absent or invalid device IDs and failed accounts cannot consume device trials', async () => {
  const f = fixture();
  try {
    for (const deviceId of [undefined, '', 'not-an-id', '0'.repeat(64), 'a'.repeat(63)]) {
      await assert.rejects(f.store.register({ ...identity, deviceId }), error => error.status === 400);
    }
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 0);
    await f.store.register(identity);
    await assert.rejects(f.store.register({ ...identity, deviceId: 'b'.repeat(64) }), error => error.status === 409);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM trial_devices').get().count, 1);
    await assert.rejects(f.store.login({ ...identity, password: 'incorrect-password', deviceId: 'b'.repeat(64) }), error => error.status === 401);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM trial_devices').get().count, 1);
  } finally { f.store.close(); }
});
test('phone-only activation needs no email; checkout collects a real email without changing original expiry', async () => {
  const f = fixture();
  try {
    const session = await f.store.register({ phone: identity.phone, password: identity.password, deviceId: identity.deviceId });
    const id = f.store.authenticate(session.token);
    const second = await f.store.register({ phone: '0201234567', password: identity.password, deviceId: 'b'.repeat(64) });
    assert.notEqual(f.store.authenticate(second.token), id);
    await assert.rejects(f.store.checkout(id, 'https://billing.example.com/payment/return'), error => error.status === 428);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM payments').get().count, 0);
    assert.equal(f.store.access(id).expiresAt, session.access.expiresAt);
    await assert.rejects(f.store.register({ phone: identity.phone, password: identity.password, deviceId: identity.deviceId }), error => error.status === 409);
    const restored = await f.store.login({ phone: identity.phone, password: identity.password });
    assert.equal(restored.access.expiresAt, session.access.expiresAt);
    await assert.rejects(f.store.checkout(id, 'https://billing.example.com/payment/return', 'invalid-email'), error => error.status === 400);
    await f.store.checkout(id, 'https://billing.example.com/payment/return', identity.email);
    assert.equal(f.store.account(id).email, identity.email);
    assert.equal(f.store.access(id).expiresAt, session.access.expiresAt);
    await f.store.checkout(id, 'https://billing.example.com/payment/return');
  } finally { f.store.close(); }
});
function fixture(path = ':memory:') {
  let now = Date.UTC(2026, 9, 2);
  let initialized;
  let response;
  const store = new BillingStore(path, { clock: () => now, paystack: async (path, data) => {
    if (data) { initialized = data; return { authorization_url: 'https://checkout.paystack.com/test-checkout' }; }
    return response;
  } });
  return { store, advance: days => { now += days * DAY; },
    setResponse: data => { response = data; },
    payment: (changes = {}) => ({ status: 'success', reference: initialized.reference, amount: initialized.amount,
      currency: initialized.currency, metadata: initialized.metadata, id: 1234567, ...changes }) };
}
test('trial warns exactly five days before expiry, then locks', async () => {
  const f = fixture();
  try {
    const session = await f.store.register(identity), id = f.store.authenticate(session.token);
    assert.equal(session.access.expiresAt - session.access.serverNow, MONTH);
    assert.equal(session.access.reminder, false);
    f.advance(24); assert.equal(f.store.access(id).reminder, false);
    f.advance(1); assert.equal(f.store.access(id).reminder, true);
    f.advance(5); assert.equal(f.store.access(id).active, false);
  } finally { f.store.close(); }
});
test('reinstall/server restart preserves original trial and paid access', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-premium-test-'));
  let store;
  try {
    const f = fixture(join(dir, 'billing.sqlite')); store = f.store;
    const session = await store.register(identity), id = store.authenticate(session.token);
    const order = await store.checkout(id, 'https://billing.example.com/payment/return');
    f.setResponse(f.payment()); await store.verify(order.reference, id);
    const expiry = store.access(id).expiresAt;
    store.close(); store = fixture(join(dir, 'billing.sqlite')).store;
    const restored = await store.login(identity);
    assert.equal(restored.access.expiresAt, expiry);
    assert.equal(restored.access.plan, 'PREMIUM');
    await assert.rejects(store.register(identity), error => error.status === 409);
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('each paid reference extends once; early renewal preserves remaining trial', async () => {
  const f = fixture();
  try {
    const session = await f.store.register(identity), id = f.store.authenticate(session.token);
    f.advance(10);
    const order = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    f.setResponse(f.payment());
    const paid = await f.store.verify(order.reference, id);
    assert.equal(paid.expiresAt, session.access.expiresAt + MONTH);
    assert.equal(paid.pricePesewas, 550);
    f.advance(5);
    assert.equal((await f.store.verify(order.reference, id)).expiresAt, paid.expiresAt);
    assert.equal(f.store.credit(order.reference, f.payment()), false);
  } finally { f.store.close(); }
});
test('expired account receives a full 30 days from verified renewal', async () => {
  const f = fixture();
  try {
    const session = await f.store.register(identity), id = f.store.authenticate(session.token);
    f.advance(40);
    const order = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    f.setResponse(f.payment()); const renewed = await f.store.verify(order.reference, id);
    assert.equal(renewed.expiresAt - renewed.serverNow, MONTH);
  } finally { f.store.close(); }
});
test('failed, pending and cancelled payments cannot grant access', async () => {
  const f = fixture();
  try {
    const session = await f.store.register(identity), id = f.store.authenticate(session.token);
    const order = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    for (const status of ['failed', 'pending', 'abandoned', 'reversed']) {
      f.setResponse(f.payment({ status }));
      assert.equal((await f.store.verify(order.reference, id)).expiresAt, session.access.expiresAt);
    }
  } finally { f.store.close(); }
});
test('wrong amount, currency, reference or account metadata is rejected', async () => {
  const f = fixture();
  try {
    const session = await f.store.register(identity), id = f.store.authenticate(session.token);
    const order = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    for (const changes of [{ amount: 1 }, { currency: 'NGN' }, { reference: 'OTHER' }, { metadata: { account_id: 'other-agent' } }]) {
      f.setResponse(f.payment(changes));
      await assert.rejects(f.store.verify(order.reference, id), error => error.status === 422);
      assert.equal(f.store.access(id).expiresAt, session.access.expiresAt);
    }
  } finally { f.store.close(); }
});
test('another account cannot verify or reuse an agent payment', async () => {
  const f = fixture();
  try {
    const first = await f.store.register(identity), id = f.store.authenticate(first.token);
    const other = await f.store.register({ ...identity, phone: '0247654321', email: 'other@example.com' });
    const otherId = f.store.authenticate(other.token);
    const order = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    await assert.rejects(f.store.verify(order.reference, otherId), error => error.status === 404);
    f.setResponse(f.payment()); await f.store.verify(order.reference, id);
    const second = await f.store.checkout(id, 'https://billing.example.com/payment/return');
    f.setResponse(f.payment());
    await assert.rejects(f.store.verify(second.reference, id), /UNIQUE/);
    assert.equal(f.store.access(id).expiresAt, first.access.expiresAt + MONTH);
  } finally { f.store.close(); }
});
test('missed webhook is recovered through pending payment verification', async () => {
  const f = fixture();
  try {
    const session = await f.store.register(identity), id = f.store.authenticate(session.token);
    await f.store.checkout(id, 'https://billing.example.com/payment/return');
    f.setResponse(f.payment());
    assert.equal((await f.store.verifyPending(id)).expiresAt, session.access.expiresAt + MONTH);
  } finally { f.store.close(); }
});
test('password and server session are required to recover access', async () => {
  const f = fixture();
  try {
    await f.store.register(identity);
    await assert.rejects(f.store.login({ ...identity, password: 'incorrect-password' }), error => error.status === 401);
    await assert.rejects(f.store.login({ ...identity, phone: '0240000000' }), error => error.status === 401);
    assert.throws(() => f.store.authenticate('forged-token'), error => error.status === 401);
    const session = await f.store.login(identity);
    assert.ok(f.store.authenticate(session.token));
    f.advance(365); assert.throws(() => f.store.authenticate(session.token), error => error.status === 401);
  } finally { f.store.close(); }
});
test('webhook requires the correct HMAC of the exact raw bytes', () => {
  const body = Buffer.from('{"event":"charge.success"}'), secret = 'test-secret';
  const signature = createHmac('sha512', secret).update(body).digest('hex');
  assert.equal(verifyWebhook(body, signature, secret), true);
  assert.equal(verifyWebhook(Buffer.from('{}'), signature, secret), false);
  assert.equal(verifyWebhook(body, signature, 'other-secret'), false);
  assert.equal(verifyWebhook(body, 'malformed', secret), false);
});
test('HTTP routes protect access and checkout, reject untrusted origins and unsigned webhooks, and restore verified access', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-premium-http-test-'));
  const secret = 'sk_test_testing_only';
  let initialized;
  let simulatedTransactionId = 7654321;
  const server = createBillingServer({ publicUrl: 'https://billing.example.com/premium', secret, price: 550,
    databasePath: join(dir, 'billing.sqlite'), origins: ['https://localhost'],
    paystack: async (path, data) => {
      if (data) { initialized = data; simulatedTransactionId++; return { authorization_url: 'https://checkout.paystack.com/testing' }; }
      return { ...initialized, status: 'success', id: simulatedTransactionId };
    } });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (path, body, token, origin = 'https://localhost') => fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    assert.equal((await call('/access')).status, 401);
    const health = await call('/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { service: 'mom-manager', status: 'ok' });
    assert.equal((await call('/payments/initialize', {})).status, 401);
    assert.equal((await call('/device/bind', { deviceId: identity.deviceId })).status, 401);
    assert.equal((await call('/auth/register', { phone: identity.phone, password: identity.password })).status, 400);
    assert.equal((await call('/auth/register', identity, undefined, 'https://untrusted.example')).status, 403);
    const registered = await call('/auth/register', identity);
    assert.equal(registered.status, 200);
    assert.equal(registered.headers.get('access-control-allow-origin'), 'https://localhost');
    const session = await registered.json();
    assert.equal((await call('/device/bind', { deviceId: identity.deviceId }, session.token)).status, 200);
    assert.equal((await call('/device/bind', { deviceId: 'invalid' }, session.token)).status, 400);
    const initializedResponse = await call('/payments/initialize', {}, session.token);
    assert.equal(initializedResponse.status, 200);
    const checkout = await initializedResponse.json();
    assert.equal(initialized.callback_url, 'https://billing.example.com/premium/payment/return');
    const body = JSON.stringify({ event: 'charge.success', data: { reference: checkout.reference } });
    const forged = await fetch(`${base}/paystack/webhook`, { method: 'POST', body });
    assert.equal(forged.status, 401);
    assert.equal((await (await call('/access', undefined, session.token)).json()).expiresAt, session.access.expiresAt);
    const webhook = await fetch(`${base}/paystack/webhook`, { method: 'POST', body,
      headers: { 'x-paystack-signature': createHmac('sha512', secret).update(body).digest('hex') } });
    assert.equal(webhook.status, 200);
    const restored = await call('/auth/login', identity);
    assert.equal((await restored.json()).access.expiresAt, session.access.expiresAt + MONTH);
    const returnPage = await fetch(`${base}/payment/return?reference=FORGED`);
    assert.equal(returnPage.status, 200);
    assert.equal((await (await call('/access', undefined, session.token)).json()).expiresAt, session.access.expiresAt + MONTH);
    const phoneOnly = await call('/auth/register', { phone: '0201234567', password: identity.password, deviceId: 'b'.repeat(64) });
    assert.equal(phoneOnly.status, 200);
    const phoneSession = await phoneOnly.json();
    assert.equal((await call('/payments/initialize', {}, phoneSession.token)).status, 428);
    const paymentEmail = 'payment-only@example.com';
    assert.equal((await call('/payments/initialize', { email: paymentEmail }, phoneSession.token)).status, 200);
    assert.equal(initialized.email, paymentEmail);
    assert.equal((await (await call('/access', undefined, phoneSession.token)).json()).expiresAt, phoneSession.access.expiresAt);
    // A private saved session enrolls an older installation for recovery without asking for its forgotten password.
    assert.equal((await call('/recovery/start', { phone: identity.phone, deviceId: 'c'.repeat(64), email: identity.email }, phoneSession.token)).status, 403);
    const recoveryStart = await call('/recovery/start', { phone: identity.phone, deviceId: 'c'.repeat(64), email: identity.email }, session.token);
    assert.equal(recoveryStart.status, 200);
    const recovery = await recoveryStart.json();
    const recoveryBody = { phone: identity.phone, deviceId: 'c'.repeat(64), recoveryToken: recovery.recoveryToken };
    const recoveryVerified = await call('/recovery/verify', recoveryBody);
    assert.equal(recoveryVerified.status, 200);
    assert.equal((await recoveryVerified.json()).paid, true);
    const complete = await call('/recovery/complete', { ...recoveryBody, newPassword: 'http-new-password' });
    assert.equal(complete.status, 200);
    const recovered = await complete.json();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.access.expiresAt, session.access.expiresAt + 2 * MONTH);
    assert.equal((await call('/access', undefined, session.token)).status, 401);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    rmSync(dir, { recursive: true, force: true });
  }
});
test('process-manager entrypoint starts listening when imported by a wrapper', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-premium-start-test-'));
  const values = { PUBLIC_URL: 'https://billing.example.com/premium', PAYSTACK_SECRET_KEY: 'sk_test_testing_only',
    DATABASE_PATH: join(dir, 'billing.sqlite'), MONTHLY_PRICE_PESEWAS: '550', ALLOWED_ORIGINS: 'https://localhost', PORT: '0', HOST: '127.0.0.1' };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  const originalArgv = process.argv[1];
  let server;
  try {
    Object.assign(process.env, values);
    process.argv[1] = '/a/process-manager/wrapper.js';
    ({ server } = await import('./start.mjs'));
    if (!server.listening) await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { service: 'mom-manager', status: 'ok' });
  } finally {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    process.argv[1] = originalArgv;
    rmSync(dir, { recursive: true, force: true });
  }
});
