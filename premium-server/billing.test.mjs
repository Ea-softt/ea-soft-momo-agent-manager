import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BillingStore, DAY, MONTH, verifyWebhook } from './billing.mjs';
import { createBillingServer } from './server.mjs';
import { once } from 'node:events';

const identity = { phone: '0241234567', email: 'agent@example.com', password: 'secure-test-password' };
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
  const server = createBillingServer({ publicUrl: 'https://billing.example.com/premium', secret, price: 550,
    databasePath: join(dir, 'billing.sqlite'), origins: ['https://localhost'],
    paystack: async (path, data) => {
      if (data) { initialized = data; return { authorization_url: 'https://checkout.paystack.com/testing' }; }
      return { ...initialized, status: 'success', id: 7654321 };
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
    assert.equal((await call('/auth/register', identity, undefined, 'https://untrusted.example')).status, 403);
    const registered = await call('/auth/register', identity);
    assert.equal(registered.status, 200);
    assert.equal(registered.headers.get('access-control-allow-origin'), 'https://localhost');
    const session = await registered.json();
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
