import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { PaymentGateway, DAY, MONTH, verifyWebhook } from './gateway.mjs';
import { createBillingServer } from './server.mjs';
import { removeLegacyStorage } from './remove-legacy-storage.mjs';

const secret = 'sk_test_testing_only';
const identity = { phone: '0241234567', deviceId: 'a'.repeat(64) };
const callback = 'https://billing.example.com/premium/payment/return';
test('deployment cleanup deletes only obsolete SQLite files and refuses directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-legacy-cleanup-'));
  try {
    const path = join(dir, 'premium.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) writeFileSync(path + suffix, 'old server data');
    writeFileSync(join(dir, '.env'), 'configuration');
    assert.equal(removeLegacyStorage(path), 4);
    assert.deepEqual(readdirSync(dir), ['.env']);
    assert.equal(removeLegacyStorage(path), 0);
    assert.throws(() => removeLegacyStorage(join(dir, '.env')), /SQLite database file/);
    writeFileSync(path, 'old data'); mkdirSync(path + '-wal');
    assert.throws(() => removeLegacyStorage(path), /directory/);
    assert.ok(readdirSync(dir).includes('premium.sqlite'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
function fixture() {
  let now = Date.UTC(2026, 9, 6), sequence = 0;
  const transactions = [], calls = [], pages = new Map();
  const paystack = async (path, body) => {
    calls.push({ path, body });
    if (path === '/page') { pages.set(body.slug, { ...body }); return { slug: body.slug }; }
    if (path.startsWith('/page/')) return pages.get(path.slice('/page/'.length));
    if (path === '/transaction/initialize') return { authorization_url: 'https://checkout.paystack.com/test-checkout' };
    if (path.startsWith('/transaction?')) {
      const page = Number(new URL('https://api.paystack.co' + path).searchParams.get('page'));
      return transactions.filter(value => value.status === 'success').slice((page - 1) * 100, page * 100);
    }
    return transactions.find(value => path === '/transaction/verify/' + value.reference);
  };
  const makeGateway = (key = secret) => new PaymentGateway({ secret: key, clock: () => now, paystack });
  const gateway = makeGateway();
  const purchaseProof = token => ({ ...identity, purchaseToken: token });
  const recoveryProof = token => ({ ...identity, recoveryToken: token });
  const pay = (options, purpose = 'premium_30_days', changes = {}) => {
    const proof = gateway.proof(options, purpose);
    const payment = { id: ++sequence, reference: proof.mode === 'transaction' ? proof.reference : 'PAYSTACK_PAGE_' + sequence,
      status: 'success', amount: 550, currency: 'GHS', paid_at: new Date(now).toISOString(), metadata: gateway.metadata(proof), ...changes };
    transactions.push(payment);
    return payment;
  };
  return { gateway, calls, transactions, pages, paystack, makeGateway, pay, purchaseProof, recoveryProof, advance: delta => { now += delta; } };
}

test('hosted Paystack payments with only referrer metadata verify against their authenticated page', async () => {
  for (const host of ['paystack.shop', 'paystack.com']) {
    const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
    const options = f.purchaseProof(checkout.purchaseToken);
    const proof = f.gateway.proof(options, 'premium_30_days');
    f.pay(options, 'premium_30_days', { metadata: { referrer: `https://${host}/pay/${proof.reference.toLowerCase()}` } });
    const result = await f.gateway.verifyPurchase(options);
    assert.equal(result.paid, true);
    assert.equal(result.access.expiresAt - result.access.serverNow, MONTH);
    assert.ok(f.calls.some(call => call.path === `/page/${proof.reference.toLowerCase()}`));
    assert.ok(f.calls.some(call => call.path.startsWith('/transaction/verify/')));
  }
});

test('encoded referrer metadata is supported without accepting unrelated or lookalike payment pages', async () => {
  const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
  const options = f.purchaseProof(checkout.purchaseToken), proof = f.gateway.proof(options, 'premium_30_days');
  const slug = proof.reference.toLowerCase();
  const payment = f.pay(options);
  for (const referrer of [`http://paystack.shop/pay/${slug}`, `https://paystack.shop.evil.test/pay/${slug}`,
    `https://paystack.shop:8443/pay/${slug}`, `https://paystack.shop/pay/${slug}-other`,
    `https://user@paystack.shop/pay/${slug}`, 'https://paystack.shop/pay/mam-' + 'b'.repeat(36)]) {
    payment.metadata = { referrer };
    assert.deepEqual(await f.gateway.verifyPurchase(options), { paid: false });
  }
  payment.metadata = JSON.stringify({ referrer: `https://paystack.shop/pay/${slug}` });
  assert.equal((await f.gateway.verifyPurchase(options)).paid, true);
});

test('a hosted page payment cannot unlock another checkout, installation, or mismatched amount', async () => {
  const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
  const options = f.purchaseProof(checkout.purchaseToken), proof = f.gateway.proof(options, 'premium_30_days');
  const slug = proof.reference.toLowerCase(), page = f.pages.get(slug);
  const payment = f.pay(options, 'premium_30_days', { metadata: { referrer: `https://paystack.shop/pay/${slug}` } });
  const original = { ...page, metadata: { ...page.metadata } };
  for (const changes of [{ amount: 1 }, { currency: 'NGN' }, { slug: 'other' },
    { metadata: { ...original.metadata, installation_hash: 'b'.repeat(64) } },
    { metadata: { ...original.metadata, phone_hash: 'b'.repeat(64) } },
    { metadata: { ...original.metadata, purpose: 'premium_recovery' } }]) {
    Object.assign(page, original, changes);
    await assert.rejects(f.gateway.verifyPurchase(options), error => error.status === 422);
  }
  Object.assign(page, original);
  payment.amount = 1;
  await assert.rejects(f.gateway.verifyPurchase(options), error => error.status === 422);
  payment.amount = 550;
  payment.metadata.order_reference = 'EA-' + 'b'.repeat(36);
  await assert.rejects(f.gateway.verifyPurchase(options), error => error.status === 422);
});

test('checkout collects email on Paystack and exposes no account, password, or receipt records', async () => {
  const f = fixture();
  const checkout = await f.gateway.startPurchase(identity, callback);
  assert.ok(checkout.url.startsWith('https://paystack.com/pay/ea-'));
  assert.match(checkout.purchaseToken, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.equal('access' in checkout, false);
  assert.equal('token' in checkout, false);
  const page = f.calls[0].body;
  assert.equal(page.amount, 550); assert.equal(page.currency, 'GHS');
  assert.equal(page.fixed_amount, true); assert.equal(page.redirect_url, callback);
  assert.equal('email' in page, false);
  assert.equal(page.metadata.phone_hash.includes(identity.phone), false);
  const options = f.purchaseProof(checkout.purchaseToken);
  assert.deepEqual(await f.gateway.verifyPurchase(options), { paid: false });
  f.pay(options);
  const result = await f.gateway.verifyPurchase(options);
  assert.equal(result.paid, true); assert.equal(result.access.expiresAt - result.access.serverNow, MONTH);
  assert.equal(result.access.phone, identity.phone);
  assert.equal('customer' in result, false);
  assert.match(result.access.paymentReference, /^EA-[a-f0-9]{36}$/);
  assert.ok(f.calls.some(call => call.path.startsWith('/transaction/verify/')));
});

test('gateway restart needs no database; receipt dates remain stable on repeat verification', async () => {
  const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
  const options = f.purchaseProof(checkout.purchaseToken);
  f.pay(options);
  const paid = await f.gateway.verifyPurchase(options);
  f.advance(60_000);
  const restarted = f.makeGateway();
  const retry = await restarted.verifyPurchase(options);
  assert.equal(retry.access.expiresAt, paid.access.expiresAt);
  assert.equal(retry.access.paymentReference, paid.access.paymentReference);
  assert.equal(Object.keys(restarted).some(key => /store|database|receipt|account|session/.test(key)), false);
  await assert.rejects(f.makeGateway('sk_test_another_key').verifyPurchase(options), error => error.status === 403);
});

test('a reinstalled app cannot reuse a previous installation payment proof', async () => {
  const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
  const options = f.purchaseProof(checkout.purchaseToken);
  f.pay(options);
  await f.gateway.verifyPurchase(options);
  await assert.rejects(f.gateway.verifyPurchase({ ...options, deviceId: 'b'.repeat(64) }), error => error.status === 403);
  await assert.rejects(f.gateway.verifyPurchase({ ...options, phone: '0201234567' }), error => error.status === 403);
  const reinstall = { ...identity, deviceId: 'b'.repeat(64) };
  const fresh = await f.gateway.startPurchase(reinstall, callback);
  const proof = { ...reinstall, purchaseToken: fresh.purchaseToken };
  assert.deepEqual(await f.gateway.verifyPurchase(proof), { paid: false });
  f.pay(proof);
  const paid = await f.gateway.verifyPurchase(proof);
  assert.equal(paid.access.expiresAt - paid.access.serverNow, MONTH);
});

test('tampered, malformed, expired, and wrong-purpose capabilities cannot verify payment', async () => {
  const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
  const token = checkout.purchaseToken;
  for (const invalid of ['', 'a'.repeat(43), 'v1.bad.bad', token.replace('v1.', 'v2.'), token.replace(/\.[^.]+$/, '.' + 'a'.repeat(43))]) {
    await assert.rejects(f.gateway.verifyPurchase(f.purchaseProof(invalid)), error => error.status === 403);
  }
  const [, encoded, signature] = token.split('.');
  const modified = JSON.parse(Buffer.from(encoded, 'base64url'));
  modified.amount = 1;
  const forged = 'v1.' + Buffer.from(JSON.stringify(modified)).toString('base64url') + '.' + signature;
  await assert.rejects(f.gateway.verifyPurchase(f.purchaseProof(forged)), error => error.status === 403);
  await assert.rejects(f.gateway.verifyRecovery(f.recoveryProof(token)), error => error.status === 403);
  f.advance(DAY);
  await assert.rejects(f.gateway.verifyPurchase(f.purchaseProof(token)), error => error.status === 410);
});

test('failed, abandoned, reversed, and pending payments cannot grant Premium or recovery', async () => {
  for (const status of ['pending', 'failed', 'abandoned', 'reversed']) {
    const f = fixture();
    const checkout = await f.gateway.startRecovery({ ...identity, email: 'agent@example.com' }, callback);
    const proof = f.recoveryProof(checkout.recoveryToken);
    f.pay(proof, 'premium_recovery', { status });
    assert.deepEqual(await f.gateway.verifyRecovery(proof), { paid: false });
    await assert.rejects(f.gateway.completeRecovery(proof), error => error.status === 402);
  }
});

test('wrong amount, currency, metadata, reference, and payment dates are rejected', async () => {
  for (const changes of [{ amount: 1 }, { currency: 'NGN' }, { id: null }, { paid_at: 'invalid' },
    { paid_at: '2025-01-01T00:00:00Z' }, { paid_at: '2027-01-01T00:00:00Z' }]) {
    const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
    const options = f.purchaseProof(checkout.purchaseToken);
    f.pay(options, 'premium_30_days', changes);
    await assert.rejects(f.gateway.verifyPurchase(options), error => error.status === 422);
  }
  for (const key of ['installation_hash', 'phone_hash', 'purpose']) {
    const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
    const options = f.purchaseProof(checkout.purchaseToken), payment = f.pay(options);
    payment.metadata[key] = 'wrong';
    await assert.rejects(f.gateway.verifyPurchase(options), error => error.status === 422);
  }
  const f = fixture(), checkout = await f.gateway.startRecovery({ ...identity, email: 'agent@example.com' }, callback);
  const options = f.recoveryProof(checkout.recoveryToken);
  const payment = f.pay(options, 'premium_recovery');
  const paystack = async () => ({ ...payment, reference: 'OTHER' });
  await assert.rejects(new PaymentGateway({ secret, clock: f.gateway.clock, paystack }).verifyRecovery(options), error => error.status === 422);
});

test('payment page lookup paginates Paystack history and verifies the exact matching transaction', async () => {
  const f = fixture(), checkout = await f.gateway.startPurchase(identity, callback);
  const options = f.purchaseProof(checkout.purchaseToken);
  for (let n = 0; n < 100; n++) f.transactions.push({ status: 'success', reference: 'unrelated_' + n, metadata: {} });
  f.pay(options);
  assert.equal((await f.gateway.verifyPurchase(options)).paid, true);
  assert.ok(f.calls.some(call => call.path.includes('page=2')));
});

test('paid recovery verifies directly with Paystack without receiving or storing passwords', async () => {
  const f = fixture();
  await assert.rejects(f.gateway.startRecovery({ ...identity, email: 'bad' }, callback), error => error.status === 400);
  const checkout = await f.gateway.startRecovery({ ...identity, email: 'agent@example.com' }, callback);
  const initialized = f.calls[0].body;
  assert.equal(initialized.email, 'agent@example.com');
  assert.equal(initialized.callback_url, callback);
  assert.equal('password' in initialized, false);
  const options = f.recoveryProof(checkout.recoveryToken);
  f.pay(options, 'premium_recovery');
  const result = await f.gateway.completeRecovery(options);
  assert.equal(result.recovered, true);
  assert.equal(result.access.expiresAt - result.access.serverNow, MONTH);
  assert.deepEqual(await f.makeGateway().completeRecovery(options), result);
  assert.equal('token' in result, false);
  await assert.rejects(f.gateway.verifyPurchase({ ...identity, purchaseToken: checkout.recoveryToken }), error => error.status === 403);
});

test('invalid installation identities and Paystack checkout addresses are rejected', async () => {
  const f = fixture();
  for (const deviceId of [undefined, '', '0'.repeat(64), 'not-an-id']) {
    await assert.rejects(f.gateway.startPurchase({ ...identity, deviceId }, callback), error => error.status === 400);
  }
  const gateway = new PaymentGateway({ secret, paystack: async () => ({ authorization_url: 'http://malicious.example/payment' }) });
  await assert.rejects(gateway.startRecovery({ ...identity, email: 'agent@example.com' }, callback), error => error.status === 502);
});

test('webhook signatures authenticate notifications without a receipt store', () => {
  const body = Buffer.from('{"event":"charge.success"}');
  const signature = createHmac('sha512', secret).update(body).digest('hex');
  assert.equal(verifyWebhook(body, signature, secret), true);
  assert.equal(verifyWebhook(Buffer.from('{}'), signature, secret), false);
  assert.equal(verifyWebhook(body, 'invalid', secret), false);
});

test('HTTP gateway writes no files, blocks old account routes, and verifies Paystack payments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-stateless-gateway-'));
  const f = fixture();
  const server = createBillingServer({ publicUrl: 'https://billing.example.com/premium', secret,
    databasePath: join(dir, 'unused.sqlite'), origins: ['https://localhost'], paystack: f.paystack, clock: f.gateway.clock });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const call = (path, body, origin = 'https://localhost') => fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const health = await call('/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { service: 'mom-manager', status: 'ok', paymentProtocol: 'stateless-v1', paymentVerification: 'hosted-page-v2' });
    assert.equal((await call('/access')).status, 410);
    assert.equal((await call('/auth/register', identity)).status, 410);
    assert.equal((await call('/payments/verify', {})).status, 410);
    assert.equal((await call('/purchase/manual/start', identity)).status, 503);
    assert.equal((await call('/purchase/start', identity, 'https://untrusted.example')).status, 403);
    assert.equal((await call('/purchase/start', null)).status, 400);
    const start = await call('/purchase/start', identity);
    assert.equal(start.status, 200);
    const checkout = await start.json();
    const proof = f.purchaseProof(checkout.purchaseToken);
    assert.deepEqual(await (await call('/purchase/verify', proof)).json(), { paid: false });
    f.pay(proof);
    assert.equal((await (await call('/purchase/verify', proof)).json()).paid, true);
    assert.equal(f.calls[0].body.redirect_url, callback);
    const body = '{"event":"charge.success","data":{"reference":"ANY"}}';
    assert.equal((await fetch(base + '/paystack/webhook', { method: 'POST', body })).status, 401);
    const signature = createHmac('sha512', secret).update(body).digest('hex');
    assert.equal((await fetch(base + '/paystack/webhook', { method: 'POST', body, headers: { 'x-paystack-signature': signature } })).status, 200);
    assert.equal((await call('/payment/return?reference=ANY')).status, 200);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('process-manager entrypoint starts without a database configuration', async () => {
  const values = { PUBLIC_URL: 'https://billing.example.com/premium', PAYSTACK_SECRET_KEY: secret,
    MONTHLY_PRICE_PESEWAS: '550', ALLOWED_ORIGINS: 'https://localhost', PORT: '0', HOST: '127.0.0.1' };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  const originalArgv = process.argv[1];
  let server;
  try {
    Object.assign(process.env, values); process.argv[1] = '/a/process-manager/wrapper.js';
    ({ server } = await import('./start.mjs'));
    if (!server.listening) await once(server, 'listening');
    assert.equal((await fetch('http://127.0.0.1:' + server.address().port + '/health')).status, 200);
  } finally {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    process.argv[1] = originalArgv;
  }
});
