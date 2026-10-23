import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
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

const referredIdentity = { phone: '0201234567', deviceId: 'd'.repeat(64) };
function paidAccess(f, phoneNumber, sequence = 1) {
  return { phone: phoneNumber, expiresAt: f.config.clock() + MONTH, paymentReference: `EA-${sequence.toString(16).padStart(36, '0')}` };
}

test('a failed registry commit cannot partially grant referral days or consume first-payment eligibility', async context => {
  const f = registryFixture(context);
  const owner = await f.registry.registerReferral(identity);
  await f.registry.registerReferral({ ...referredIdentity, referralCode: owner.code });
  mkdirSync(f.config.file + '.tmp');
  await assert.rejects(f.registry.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone)));
  assert.equal(f.registry.referralRewards(identity).bonuses.length, 0);
  assert.equal(f.registry.referralDetails(f.registry.state, referredIdentity.phone).awaitingFirstPayment, true);
  rmSync(f.config.file + '.tmp', { recursive: true });
  await f.registry.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone));
  assert.equal(f.registry.referralRewards(identity).bonuses.length, 1);
});

test('first verified Premium payment awards both parties three days once, including concurrent retries and restart', async context => {
  const f = registryFixture(context);
  const owner = await f.registry.registerReferral(identity);
  assert.match(owner.code, /^[0-9]{3}$/);
  assert.equal((await f.registry.registerReferral(identity)).code, owner.code);
  const recruit = await f.registry.registerReferral({ ...referredIdentity, referralCode: owner.code.toUpperCase() });
  assert.equal(recruit.referredByCode, owner.code);
  assert.equal(recruit.awaitingFirstPayment, true);
  const dashboard = f.registry.dashboard();
  assert.equal(dashboard.users.find(user => user.phone === identity.phone).referralCode, owner.code);
  assert.equal(dashboard.users.find(user => user.phone === identity.phone).referredByCode, null);
  assert.equal(dashboard.users.find(user => user.phone === referredIdentity.phone).referralCode, recruit.code);
  assert.equal(dashboard.users.find(user => user.phone === referredIdentity.phone).referredByCode, owner.code);
  assert.equal(f.registry.referralRewards(identity).bonuses.length, 0);
  assert.equal(f.registry.referralRewards(referredIdentity).bonuses.length, 0);
  const access = paidAccess(f, referredIdentity.phone);
  await Promise.all([f.registry.recordPayment(referredIdentity, access), f.registry.recordPayment(referredIdentity, access)]);
  const reopened = new AdminRegistry(f.config);
  for (const user of [identity, referredIdentity]) {
    const rewards = reopened.referralRewards(user);
    assert.equal(rewards.bonuses.length, 1);
    assert.equal(rewards.bonuses[0].days, 3);
    assert.equal(rewards.bonuses[0].phone, user.phone);
  }
  await reopened.recordPayment(referredIdentity, access);
  await reopened.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone, 2));
  assert.equal(reopened.referralRewards(identity).bonuses.length, 1);
  assert.equal(reopened.referralDetails(reopened.state, identity.phone).qualifiedReferrals, 1);
  assert.equal(reopened.referralDetails(reopened.state, referredIdentity.phone).awaitingFirstPayment, false);
  assert.equal(reopened.referralDetails(reopened.state, referredIdentity.phone).earnedDays, 3);
});

test('referral codes reject self-referral, invalid codes, existing users, changed attribution and installations owned by another phone', async context => {
  const f = registryFixture(context);
  const owner = await f.registry.registerReferral(identity);
  await assert.rejects(f.registry.registerReferral({ ...identity, referralCode: owner.code }), /yourself/);
  const unknownCode = owner.code === '000' ? '001' : '000';
  await assert.rejects(f.registry.registerReferral({ ...referredIdentity, referralCode: unknownCode }), /not found/);
  for (const referralCode of ['23', '2311', 'abc', '123456789']) {
    assert.throws(() => f.registry.registerReferral({ ...referredIdentity, referralCode }), /valid referral/);
  }
  assert.equal(Object.values(f.registry.state.devices).some(device => device.phone === referredIdentity.phone), false);
  assert.throws(() => f.registry.registerReferral({ ...referredIdentity, referralCode: 12 }), /valid referral/);
  await f.registry.registerReferral({ ...referredIdentity, referralCode: owner.code });
  const another = { phone: '0551234567', deviceId: 'e'.repeat(64) };
  const other = await f.registry.registerReferral(another);
  await assert.rejects(f.registry.registerReferral({ ...referredIdentity, referralCode: other.code }), /new user/);
  await assert.rejects(f.registry.registerReferral({ ...referredIdentity, deviceId: identity.deviceId }), error => error.status === 403);
  assert.throws(() => f.registry.referralRewards({ ...referredIdentity, deviceId: identity.deviceId }), error => error.status === 403);
  const existing = { phone: '0261234567', deviceId: 'f'.repeat(64) };
  await f.registry.heartbeat(existing);
  await assert.rejects(f.registry.registerReferral({ ...existing, referralCode: owner.code }), /new user/);
  await f.registry.registerReferral(existing);
  await assert.rejects(f.registry.registerReferral({ ...existing, referralCode: owner.code }), /new user/);
});

test('a paid user cannot earn a new-user referral reward by reinstalling or registering late', async context => {
  const f = registryFixture(context);
  const owner = await f.registry.registerReferral(identity);
  await f.registry.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone));
  await assert.rejects(f.registry.registerReferral({ ...referredIdentity, deviceId: '9'.repeat(64), referralCode: owner.code }), /new user/);
  assert.equal(Object.keys(f.registry.state.referrals.bonuses).length, 0);
});

test('three-digit referral codes stay unique and handle the full code space without blocking payment', async context => {
  const f = registryFixture(context);
  f.registry.state.referrals.users = Object.fromEntries(Array.from({ length: 999 }, (_, index) => [
    `0${String(index).padStart(9, '0')}`,
    { code: String(index).padStart(3, '0'), firstPaidAt: null, referredBy: null, rewardedAt: null }
  ]));
  const last = await f.registry.registerReferral(identity);
  assert.equal(last.code, '999');
  assert.equal(new AdminRegistry(f.config).state.referrals.users[identity.phone].code, '999');
  await assert.rejects(f.registry.registerReferral(referredIdentity), error => error.status === 503);
  await f.registry.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone));
  assert.equal(f.registry.dashboard().users.find(user => user.phone === referredIdentity.phone).premium, 'ACTIVE');
});

test('old long referral codes are shortened without changing attribution or reward eligibility', async context => {
  const f = registryFixture(context);
  await f.registry.registerReferral(identity);
  const original = f.registry.state.referrals.users[identity.phone];
  original.code = 'MOMO-123456789A';
  const changed = await f.registry.registerReferral(identity);
  assert.match(changed.code, /^[0-9]{3}$/);
  assert.equal(f.registry.state.referrals.users[identity.phone].firstPaidAt, original.firstPaidAt);
  await f.registry.registerReferral({ ...referredIdentity, referralCode: changed.code });
  await f.registry.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone));
  assert.equal(new AdminRegistry(f.config).referralRewards(identity).bonuses.length, 1);
});

test('reinstallation cannot replay bonuses and each distinct referred payer can earn another three days', async context => {
  const f = registryFixture(context);
  const owner = await f.registry.registerReferral(identity);
  await f.registry.registerReferral({ ...referredIdentity, referralCode: owner.code });
  await f.registry.recordPayment(referredIdentity, paidAccess(f, referredIdentity.phone));
  const reinstalled = { ...referredIdentity, deviceId: '9'.repeat(64) };
  await f.registry.registerReferral(reinstalled);
  assert.equal(f.registry.referralRewards(reinstalled).bonuses.length, 0);
  await f.registry.recordPayment(reinstalled, paidAccess(f, referredIdentity.phone, 2));
  assert.equal(f.registry.referralRewards(identity).bonuses.length, 1);
  const another = { phone: '0551234567', deviceId: 'e'.repeat(64) };
  await f.registry.registerReferral({ ...another, referralCode: owner.code });
  await f.registry.recordPayment(another, paidAccess(f, another.phone, 3));
  assert.equal(f.registry.referralRewards(identity).bonuses.length, 2);
  assert.equal(f.registry.referralDetails(f.registry.state, identity.phone).earnedDays, 6);
});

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
  const access = { phone: identity.phone, expiresAt: f.config.clock() + MONTH, paymentReference: 'EA-' + '1'.repeat(36) };
  await f.registry.recordPayment(identity, access);
  await Promise.all([f.registry.recordPayment(identity, access), f.registry.recordPayment(identity, access)]);
  assert.equal(f.registry.dashboard().users[0].expiresAt, access.expiresAt);
  const renewed = { ...access, paymentReference: 'EA-' + '2'.repeat(36) };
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

test('MTN claims bind to one installation, reject duplicate carrier IDs, and activate only after admin approval', async context => {
  const f = registryFixture(context);
  const start = await f.registry.startManualPayment(identity);
  assert.equal(start.pricePesewas, 550);
  assert.equal(start.recipient, '0541021978');
  assert.equal((await f.registry.manualPaymentStatus({ ...identity, claimToken: start.claimToken })).status, 'started');
  assert.throws(() => f.registry.submitManualPayment({ ...identity, claimToken: start.claimToken, transactionId: 'not-a-number' }), error => error.status === 400);
  await f.registry.setPrice({ pricePesewas: 725 });
  assert.equal((await f.registry.submitManualPayment({ ...identity, claimToken: start.claimToken, transactionId: '90671672776' })).status, 'pending_review');
  assert.equal((await f.registry.submitManualPayment({ ...identity, claimToken: start.claimToken, transactionId: '90671672776' })).status, 'pending_review');
  assert.throws(() => f.registry.manualPaymentStatus({ ...identity, phone: '0201234567', claimToken: start.claimToken }), error => error.status === 404);

  assert.equal(f.registry.manualPaymentStatus({ ...identity, claimToken: start.claimToken }).status, 'pending_review');
  assert.equal(f.registry.dashboard().users.length, 0);
  assert.equal(f.registry.pendingManualPayments().length, 1);
  await f.registry.reviewManualPayment({ claimId: f.registry.pendingManualPayments()[0].claimId, decision: 'approve' });
  const approved = f.registry.manualPaymentStatus({ ...identity, claimToken: start.claimToken });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.access.pricePesewas, 550);
  assert.equal(approved.access.expiresAt - approved.access.serverNow, MONTH);
  assert.equal(approved.access.periodDays, 30);
  assert.equal(f.registry.dashboard().users[0].premiumSource, 'PAYMENT_VERIFIED');
  assert.equal(f.registry.pendingManualPayments().length, 0);
  assert.ok(!readFileSync(f.config.file, 'utf8').includes(identity.deviceId));

  const duplicate = await f.registry.startManualPayment({ ...identity, deviceId: 'b'.repeat(64) });
  await assert.rejects(f.registry.submitManualPayment({ ...identity, deviceId: 'b'.repeat(64), claimToken: duplicate.claimToken, transactionId: '90671672776' }), error => error.status === 409);
  assert.equal(f.registry.dashboard().totals.premium, 1);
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
  assert.equal((await call('/admin/manual-payments/review', { claimId: '0'.repeat(32), decision: 'approve' })).status, 401);
  const session = await (await call('/admin/login', { phone, password })).json();
  const manualIdentity = { phone: '0245550101', deviceId: 'd'.repeat(64) };
  const claim = await (await call('/purchase/manual/start', manualIdentity)).json();
  assert.equal(claim.pricePesewas, 550);
  assert.equal(claim.recipient, '0541021978');
  const submitted = await call('/purchase/manual/submit', { ...manualIdentity, claimToken: claim.claimToken, transactionId: '99671672776' });
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).status, 'pending_review');
  const claimDashboard = await (await call('/admin/dashboard', undefined, session.token)).json();
  assert.equal(claimDashboard.pendingManualPayments.length, 1);
  const review = await (await call('/purchase/manual/status', { ...manualIdentity, claimToken: claim.claimToken })).json();
  assert.equal(review.status, 'pending_review');
  const approvedReview = await call('/admin/manual-payments/review', { claimId: claimDashboard.pendingManualPayments[0].claimId, decision: 'approve' }, session.token);
  assert.equal(approvedReview.status, 200);
  assert.equal((await (await call('/purchase/manual/status', { ...manualIdentity, claimToken: claim.claimToken })).json()).status, 'approved');
  const referrer = { phone: '0551234567', deviceId: 'e'.repeat(64) };
  const referred = identity;
  const referral = await (await call('/referrals/register', referrer)).json();
  assert.match(referral.code, /^[0-9]{3}$/);
  assert.equal((await call('/referrals/register', { ...referred, referralCode: referral.code })).status, 200);
  assert.equal((await (await call('/referrals/rewards', referred)).json()).bonuses.length, 0);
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
  assert.equal((await (await call('/purchase/verify', options)).json()).paid, false);
  assert.equal((await (await call('/referrals/rewards', identity)).json()).bonuses.length, 0);
  payments.push({ id: 1, reference: 'PAYSTACK_ADMIN_TEST', status: 'success', amount: proof.amount, currency: 'GHS', paid_at: new Date(f.config.clock()).toISOString(), metadata: gateway.metadata(proof) });
  assert.equal((await (await call('/purchase/verify', options)).json()).paid, true);
  assert.equal((await (await call('/purchase/verify', options)).json()).paid, true);
  const dashboard = await (await call('/admin/dashboard', undefined, session.token)).json();
  assert.equal(dashboard.totals.premium, 2);
  const paidUser = dashboard.users.find(user => user.phone === identity.phone);
  assert.equal(paidUser.email, 'agent@example.com');
  assert.equal(paidUser.expiresAt, f.config.clock() + MONTH);
  assert.equal(new AdminRegistry(f.config).dashboard().pricePesewas, 900);
  assert.equal((await (await call('/referrals/rewards', identity)).json()).bonuses[0].days, 3);
  assert.equal((await (await call('/referrals/rewards', referrer)).json()).bonuses.length, 1);
  assert.equal((await call('/referrals/rewards', { ...identity, deviceId: 'f'.repeat(64) })).status, 403);
});
