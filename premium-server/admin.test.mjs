import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminRegistry, hashAdminPassword } from './admin.mjs';
import { createBillingServer } from './server.mjs';
import { PaymentGateway, DAY, MONTH } from './gateway.mjs';

const phone = '0541021978', password = 'test-admin-password-only', secret = 'sk_test_admin_tests';
const passwordHash = await hashAdminPassword(password);
const identity = { phone: '0241234567', deviceId: 'a'.repeat(64) };
function registryFixture(context) {
  const dir = mkdtempSync(join(tmpdir(), 'momo-admin-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = Date.UTC(2026, 9, 9);
  const config = { file: join(dir, 'admin.json'), phone, passwordHash, secret, clock: () => now };
  const registry = new AdminRegistry(config);
  return { registry, config, advance: value => { now += value; } };
}

test('admin credentials are verified on the server and sessions reject tampering, other users and expiry', async context => {
  const f = registryFixture(context);
  await assert.rejects(f.registry.login({ phone, password: 'incorrect' }), error => error.status === 401);
  await assert.rejects(f.registry.login({ phone: identity.phone, password }), error => error.status === 401);
  const session = await f.registry.login({ phone, password });
  assert.doesNotThrow(() => f.registry.authorize(`Bearer ${session.token}`));
  assert.throws(() => f.registry.authorize('Bearer fake'), error => error.status === 401);
  const [payload, signature] = session.token.split('.');
  const changed = Buffer.from(JSON.stringify({ phone: identity.phone, expiresAt: Date.now() + DAY })).toString('base64url');
  assert.throws(() => f.registry.authorize(`Bearer ${changed}.${signature}`), error => error.status === 401);
  const rotated = new AdminRegistry({ ...f.config, passwordHash: await hashAdminPassword('another-test-password') });
  assert.throws(() => rotated.authorize(`Bearer ${payload}.${signature}`), error => error.status === 401);
  f.advance(60 * 60_000);
  assert.throws(() => f.registry.authorize(`Bearer ${session.token}`), error => error.status === 401);
});

test('price and unique user activity survive restart, with activity independent of Premium', async context => {
  const f = registryFixture(context);
  for (const pricePesewas of [0, -1, 1.5, '550', 100_000_001]) assert.throws(() => f.registry.setPrice({ pricePesewas }));
  await f.registry.setPrice({ pricePesewas: 725 });
  await f.registry.heartbeat({ ...identity, companyName: 'First company', premiumRemainingMs: MONTH });
  await f.registry.heartbeat({ ...identity, deviceId: 'b'.repeat(64), premiumRemainingMs: 0 });
  await f.registry.heartbeat({ phone: '0201234567', deviceId: 'c'.repeat(64), premiumRemainingMs: 0 });
  let dashboard = new AdminRegistry(f.config).dashboard();
  assert.equal(dashboard.pricePesewas, 725);
  assert.deepEqual(dashboard.totals, { users: 2, active: 2, premium: 1 });
  assert.equal(dashboard.users.find(user => user.phone === identity.phone).installations, 2);
  assert.equal(dashboard.users.find(user => user.phone === identity.phone).premiumSource, 'APP_REPORTED');
  assert.ok(!readFileSync(f.config.file, 'utf8').includes(identity.deviceId));
  f.advance(DAY + 1);
  dashboard = f.registry.dashboard();
  assert.deepEqual(dashboard.totals, { users: 2, active: 0, premium: 1 });
  await assert.rejects(f.registry.heartbeat({ ...identity, phone: '0201234567' }), error => error.status === 403);
  assert.throws(() => f.registry.heartbeat({ ...identity, premiumRemainingMs: -1 }));
});

test('agent email is validated, saved across restarts and updated by activity reports', async context => {
  const f = registryFixture(context);
  await f.registry.heartbeat({ ...identity, email: '  agent@example.com  ' });
  assert.equal(new AdminRegistry(f.config).dashboard().users[0].email, 'agent@example.com');
  await f.registry.heartbeat(identity);
  assert.equal(f.registry.dashboard().users[0].email, 'agent@example.com');
  for (const email of ['invalid', 'a@b', 'a b@example.com', 42, null, `${'a'.repeat(250)}@example.com`]) {
    assert.throws(() => f.registry.heartbeat({ ...identity, email }), error => error.status === 400);
  }
  f.advance(1);
  await f.registry.heartbeat({ ...identity, deviceId: 'b'.repeat(64), email: 'updated@example.com' });
  assert.equal(f.registry.dashboard().users[0].email, 'updated@example.com');
  f.advance(1);
  await f.registry.heartbeat({ ...identity, deviceId: 'b'.repeat(64), email: '' });
  assert.equal(f.registry.dashboard().users[0].email, '');
  await f.registry.heartbeat({ phone: '0201234567', deviceId: 'c'.repeat(64) });
  assert.equal(f.registry.dashboard().users.find(user => user.phone === '0201234567').email, '');
});

test('verified payments accumulate once per installation and heartbeat cannot grant server access', async context => {
  const f = registryFixture(context);
  const access = { phone: identity.phone, expiresAt: f.config.clock() + MONTH, paymentReference: 'MAM-' + '1'.repeat(36) };
  await f.registry.recordPayment(identity, access);
  await Promise.all([f.registry.recordPayment(identity, access), f.registry.recordPayment(identity, access)]);
  assert.equal(f.registry.dashboard().users[0].expiresAt, access.expiresAt);
  const renewed = { ...access, paymentReference: 'MAM-' + '2'.repeat(36) };
  await f.registry.recordPayment(identity, renewed);
  assert.equal(f.registry.dashboard().users[0].expiresAt, access.expiresAt + MONTH);
  assert.equal(f.registry.dashboard().users[0].premiumSource, 'PAYMENT_VERIFIED');
  f.advance(1);
  await f.registry.heartbeat({ ...identity, premiumRemainingMs: 0 });
  assert.equal(f.registry.dashboard().users[0].premium, 'UNPAID');
  assert.equal(f.registry.state.devices[Object.keys(f.registry.state.devices)[0]].expiresAt, access.expiresAt + MONTH);
  f.advance(2 * MONTH);
  assert.equal(new AdminRegistry(f.config).dashboard().totals.premium, 0);
});

test('HTTP admin requires a server session and pricing changes preserve pending checkouts', async context => {
  const f = registryFixture(context), payments = [], pages = new Map();
  const paystack = async (path, body) => {
    if (path === '/page') { pages.set(body.slug, body); return { slug: body.slug }; }
    if (path === '/transaction/initialize') return { authorization_url: 'https://checkout.paystack.com/admin-recovery-test' };
    if (path.startsWith('/page/')) return pages.get(path.slice(6));
    if (path.startsWith('/transaction?')) return payments;
    if (path.startsWith('/transaction/verify/')) return payments.find(payment => path.endsWith(payment.reference));
    throw new Error('Unexpected payment request');
  };
  const server = createBillingServer({ publicUrl: 'https://billing.example/premium', secret, origins: ['https://localhost'], clock: f.config.clock, paystack, admin: f.config });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, body, token) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Origin: 'https://localhost', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await call('/admin/dashboard')).status, 401);
  assert.equal((await call('/admin/price', { pricePesewas: 1, role: 'admin' })).status, 401);
  const session = await (await call('/admin/login', { phone, password })).json();
  assert.equal((await call('/app/heartbeat', { ...identity, email: 'bad' })).status, 400);
  assert.equal((await call('/app/heartbeat', { ...identity, email: 'agent@example.com' })).status, 200);
  const old = await (await call('/purchase/start', identity)).json();
  assert.equal((await call('/admin/price', { pricePesewas: 900 }, session.token)).status, 200);
  const config = await (await call('/app/config')).json();
  assert.equal(config.pricePesewas, 900);
  const newer = await (await call('/purchase/start', identity)).json();
  assert.equal(newer.pricePesewas, 900);
  const recovery = await (await call('/recovery/start', { ...identity, email: 'test@example.com' })).json();
  assert.equal(recovery.pricePesewas, 900);
  const gateway = new PaymentGateway({ secret, price: 900, clock: f.config.clock, paystack });
  const options = { ...identity, purchaseToken: old.purchaseToken };
  const proof = gateway.proof(options, 'premium_30_days');
  assert.equal(proof.amount, 550);
  payments.push({ id: 1, reference: 'PAYSTACK_ADMIN_TEST', status: 'success', amount: proof.amount, currency: 'GHS', paid_at: new Date(f.config.clock()).toISOString(), metadata: gateway.metadata(proof) });
  assert.equal((await (await call('/purchase/verify', options)).json()).paid, true);
  assert.equal((await (await call('/purchase/verify', options)).json()).paid, true);
  const dashboard = await (await call('/admin/dashboard', undefined, session.token)).json();
  assert.equal(dashboard.totals.premium, 1);
  assert.equal(dashboard.users[0].email, 'agent@example.com');
  assert.equal(dashboard.users[0].expiresAt, f.config.clock() + MONTH);
  assert.equal(new AdminRegistry(f.config).dashboard().pricePesewas, 900);
});
