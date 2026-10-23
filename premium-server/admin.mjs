import { randomBytes, randomInt, createHash, createHmac, timingSafeEqual, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BillingError, DAY, MONTH } from './gateway.mjs';

const scrypt = promisify(scryptCallback);
const hash = value => createHash('sha256').update(value).digest('hex');
export async function hashAdminPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) throw new Error('Use an admin password with 12–128 characters.');
  const salt = randomBytes(16).toString('hex');
  return `scrypt:${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}

export class AdminRegistry {
  constructor({ file, phone, passwordHash, secret, price = 550, clock = Date.now }) {
    if (!file || !/^0[0-9]{9}$/.test(phone || '') || !/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash || '') || !secret)
      throw new Error('Configure ADMIN_PHONE, ADMIN_PASSWORD_HASH and ADMIN_DATA_PATH.');
    this.file = file; this.phone = phone; this.passwordHash = passwordHash; this.secret = secret; this.clock = clock;
    this.state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, pricePesewas: price, devices: {}, payments: {}, manualClaims: {} };
    if (this.state.version !== 1 || !Number.isSafeInteger(this.state.pricePesewas) || this.state.pricePesewas <= 0 ||
        !this.state.devices || !this.state.payments ||
        (this.state.manualClaims !== undefined && (!this.state.manualClaims || typeof this.state.manualClaims !== 'object' || Array.isArray(this.state.manualClaims))))
      throw new Error('Admin registry is invalid; restore its backup before starting.');
    this.writes = Promise.resolve();
    this.state.referrals ??= { users: {}, bonuses: {} };
    this.state.manualClaims ??= {};
    this.state.notifications ??= [];
    this.state.notificationSequence ??= 0;
  }
  change(operation) {
    const job = this.writes.then(async () => {
      const next = structuredClone(this.state);
      const result = operation(next);
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.tmp`;
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
      await rename(temporary, this.file);
      this.state = next;
      return result;
    });
    this.writes = job.catch(() => {});
    return job;
  }
  async login({ phone, password }) {
    if (typeof password !== 'string' || password.length > 128) throw new BillingError('Incorrect admin phone number or password.', 401);
    const [, salt, expected] = this.passwordHash.split(':');
    const actual = await scrypt(password, salt, 64);
    if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || phone !== this.phone)
      throw new BillingError('Incorrect admin phone number or password.', 401);
    const expiresAt = this.clock() + 60 * 60_000;
    const payload = Buffer.from(JSON.stringify({ phone, expiresAt, nonce: randomBytes(16).toString('hex') })).toString('base64url');
    const signature = createHmac('sha256', this.secret).update(`admin:${this.passwordHash}:${payload}`).digest('base64url');
    return { token: `${payload}.${signature}`, expiresAt, phone };
  }
  authorize(header) {
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!/^[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/.test(token)) throw new BillingError('Sign in as admin.', 401);
    const [payload, signature] = token.split('.');
    const expected = createHmac('sha256', this.secret).update(`admin:${this.passwordHash}:${payload}`).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new BillingError('Sign in as admin.', 401);
    let session;
    try { session = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { throw new BillingError('Sign in as admin.', 401); }
    if (session.phone !== this.phone || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= this.clock()) throw new BillingError('Admin session expired. Sign in again.', 401);
  }
  setPrice({ pricePesewas }) {
    if (!Number.isSafeInteger(pricePesewas) || pricePesewas < 1 || pricePesewas > 100_000_000) throw new BillingError('Enter a valid price between GH₵0.01 and GH₵1,000,000.00.');
    return this.change(state => { state.pricePesewas = pricePesewas; return { pricePesewas }; });
  }
  notify(state, type, phone, details = {}) {
    const id = ++state.notificationSequence;
    state.notifications.push({ id, type, phone, createdAt: this.clock(), ...details });
    if (state.notifications.length > 500) state.notifications.splice(0, state.notifications.length - 500);
  }
  heartbeat({ phone, deviceId, companyName = '', email, premiumRemainingMs }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || !/^[a-f0-9]{64}$/.test(deviceId || '') || /^0+$/.test(deviceId)) throw new BillingError('Invalid app identity.');
    if (typeof companyName !== 'string' || companyName.length > 250) throw new BillingError('Invalid company name.');
    if (email !== undefined && (typeof email !== 'string' || email.trim().length > 250 || (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())))) throw new BillingError('Invalid email address.');
    if (premiumRemainingMs !== undefined && (!Number.isSafeInteger(premiumRemainingMs) || premiumRemainingMs < 0 || premiumRemainingMs > 36500 * DAY)) throw new BillingError('Invalid Premium status report.');
    const deviceHash = hash(deviceId), now = this.clock();
    return this.change(state => {
      const previous = state.devices[deviceHash];
      if (previous && previous.phone !== phone) throw new BillingError('This installation belongs to another number.', 403);
      const isNewUser = !Object.values(state.devices).some(device => device.phone === phone);
      state.devices[deviceHash] = { ...previous, phone, companyName, email: email === undefined ? previous?.email || '' : email.trim(), joinedAt: previous?.joinedAt || now, lastSeenAt: now, expiresAt: previous?.expiresAt || 0 };
      if (premiumRemainingMs !== undefined) Object.assign(state.devices[deviceHash], { reportedExpiresAt: premiumRemainingMs ? now + premiumRemainingMs : 0, reportedAt: now });
      if (isNewUser) this.notify(state, 'new_user', phone, { companyName, email: email?.trim() || '' });
      return { recorded: true };
    });
  }
  applyVerifiedPayment(state, deviceHash, access, now) {
    const previous = state.devices[deviceHash];
    if (previous && previous.phone !== access.phone) throw new BillingError('This installation belongs to another number.', 403);
    if (state.payments[access.paymentReference]) return;
    const paidAt = access.expiresAt - MONTH;
    const device = previous || { phone: access.phone, companyName: '', joinedAt: now, lastSeenAt: now, expiresAt: 0 };
    device.expiresAt = Math.max(device.expiresAt, paidAt) + MONTH;
    device.lastVerifiedAt = now;
    state.devices[deviceHash] = device;
    state.payments[access.paymentReference] = { deviceHash, paidAt };
    const account = state.referrals.users[access.phone];
    if (account && !account.firstPaidAt) {
      account.firstPaidAt = now;
      if (account.referredBy) {
        const referrer = state.referrals.users[account.referredBy];
        const referrerDevice = Object.entries(state.devices).filter(([, row]) => row.phone === account.referredBy)
          .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)[0]?.[0];
        if (!referrer || !referrerDevice) throw new BillingError('Could not credit this referral. Try verifying payment again.', 503);
        for (const [recipient, target] of [[access.phone, deviceHash], [account.referredBy, referrerDevice]]) {
          const id = `REF-${randomBytes(16).toString('hex')}`;
          state.referrals.bonuses[id] = { id, phone: recipient, deviceHash: target, days: 3, awardedAt: now };
        }
        account.rewardedAt = now;
      }
    }
  }
  recordPayment(options, access) {
    const deviceHash = options.deviceHash || hash(options.deviceId), now = this.clock();
    if (!/^[a-f0-9]{64}$/.test(deviceHash)) throw new BillingError('Invalid app identity.');
    return this.change(state => this.applyVerifiedPayment(state, deviceHash, access, now));
  }
  startManualPayment({ phone, deviceId }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || !/^[a-f0-9]{64}$/.test(deviceId || '') || /^0+$/.test(deviceId))
      throw new BillingError('Invalid app identity.');
    const claimToken = randomBytes(32).toString('base64url');
    const tokenHash = hash(claimToken), deviceHash = hash(deviceId), claimId = randomBytes(16).toString('hex'), now = this.clock();
    return this.change(state => {
      state.manualClaims[tokenHash] = { claimId, phone, deviceHash, amountPesewas: state.pricePesewas,
        recipient: '0541021978', status: 'started', createdAt: now, expiresAt: now + DAY };
      return { claimToken, pricePesewas: state.pricePesewas, recipient: '0541021978', expiresAt: now + DAY };
    });
  }
  submitManualPayment({ phone, deviceId, claimToken, transactionId }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || !/^[a-f0-9]{64}$/.test(deviceId || '') ||
        !/^[A-Za-z0-9_-]{43}$/.test(claimToken || '') || !/^[0-9]{8,20}$/.test(transactionId || ''))
      throw new BillingError('Invalid payment claim.');
    const tokenHash = hash(claimToken), deviceHash = hash(deviceId), now = this.clock();
    return this.change(state => {
      const claim = state.manualClaims[tokenHash];
      if (!claim || claim.phone !== phone || claim.deviceHash !== deviceHash) throw new BillingError('Payment claim not found.', 404);
      if (['pending', 'approved'].includes(claim.status) && claim.transactionId === transactionId) return { status: claim.status === 'approved' ? 'approved' : 'pending_review' };
      if (claim.status !== 'started' || claim.expiresAt <= now) throw new BillingError('Payment claim expired or already submitted.', 410);
      const duplicate = Object.values(state.manualClaims).some(other =>
        other !== claim && other.transactionId === transactionId && ['pending', 'approved'].includes(other.status));
      if (duplicate) throw new BillingError('This carrier transaction ID has already been submitted.', 409);
      claim.transactionId = transactionId;
      claim.submittedAt = now;
      claim.status = 'pending';
      this.notify(state, 'premium_payment', phone, { claimId: claim.claimId, amountPesewas: claim.amountPesewas, transactionId });
      return { status: 'pending_review' };
    });
  }
  approveClaim(state, claim, now) {
    const access = { phone: claim.phone, serverNow: now, expiresAt: now + MONTH, trialEndsAt: now,
      active: true, plan: 'PREMIUM', reminder: false, pricePesewas: claim.amountPesewas,
      currency: 'GHS', periodDays: 30, paymentReference: `EA-${hash(`mtn:${claim.claimId}`).slice(0, 36)}` };
    this.applyVerifiedPayment(state, claim.deviceHash, access, now);
    claim.status = 'approved';
    claim.access = access;
    claim.reviewedAt = now;
  }
  manualPaymentStatus({ phone, deviceId, claimToken }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || !/^[a-f0-9]{64}$/.test(deviceId || '') ||
        !/^[A-Za-z0-9_-]{43}$/.test(claimToken || '')) throw new BillingError('Invalid payment claim.');
    const claim = this.state.manualClaims[hash(claimToken)];
    if (!claim || claim.phone !== phone || claim.deviceHash !== hash(deviceId)) throw new BillingError('Payment claim not found.', 404);
    const status = claim.status === 'pending' ? 'pending_review' :
      claim.status === 'started' && claim.expiresAt <= this.clock() ? 'expired' : claim.status;
    return { status,
      ...(claim.status === 'approved' ? { access: claim.access } : {}) };
  }
  reviewManualPayment({ claimId, decision }) {
    if (!/^[a-f0-9]{32}$/.test(claimId || '') || !['approve', 'reject'].includes(decision))
      throw new BillingError('Invalid manual payment review.');
    const now = this.clock();
    return this.change(state => {
      const claim = Object.values(state.manualClaims).find(value => value.claimId === claimId);
      if (!claim) throw new BillingError('Payment claim not found.', 404);
      if (claim.status !== 'pending') throw new BillingError('Only pending payment claims can be reviewed.', 409);
      claim.reviewedAt = now;
      if (decision === 'reject') {
        claim.status = 'rejected';
        return { status: claim.status };
      }
      this.approveClaim(state, claim, now);
      return { status: claim.status };
    });
  }
  pendingManualPayments() {
    return Object.values(this.state.manualClaims)
      .filter(claim => claim.status === 'pending')
      .map(({ claimId, phone, amountPesewas, recipient, transactionId, submittedAt }) =>
        ({ claimId, phone, amountPesewas, recipient, transactionId, submittedAt }))
      .sort((a, b) => a.submittedAt - b.submittedAt);
  }
  updateUser({ phone, companyName, email }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || typeof companyName !== 'string' || companyName.length > 250 ||
        typeof email !== 'string' || email.trim().length > 250 || (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())))
      throw new BillingError('Enter a valid company name and email address.');
    return this.change(state => {
      const entries = Object.values(state.devices).filter(device => device.phone === phone);
      if (!entries.length) throw new BillingError('User not found.', 404);
      for (const device of entries) { device.companyName = companyName; device.email = email.trim(); }
      return { phone, companyName, email: email.trim() };
    });
  }
  deleteUser({ phone }) {
    if (!/^0[0-9]{9}$/.test(phone || '')) throw new BillingError('Invalid user phone number.');
    return this.change(state => {
      const deviceHashes = Object.entries(state.devices).filter(([, device]) => device.phone === phone).map(([id]) => id);
      if (!deviceHashes.length) throw new BillingError('User not found.', 404);
      const assigned = new Set(deviceHashes);
      for (const id of deviceHashes) delete state.devices[id];
      for (const [reference, payment] of Object.entries(state.payments)) if (assigned.has(payment.deviceHash)) delete state.payments[reference];
      for (const [token, claim] of Object.entries(state.manualClaims)) if (claim.phone === phone || assigned.has(claim.deviceHash)) delete state.manualClaims[token];
      delete state.referrals.users[phone];
      for (const account of Object.values(state.referrals.users)) if (account.referredBy === phone) account.referredBy = null;
      for (const [id, bonus] of Object.entries(state.referrals.bonuses)) if (bonus.phone === phone || assigned.has(bonus.deviceHash)) delete state.referrals.bonuses[id];
      return { deleted: true };
    });
  }
  notifications({ after = 0 }) {
    if (!Number.isSafeInteger(after) || after < 0) throw new BillingError('Invalid notification cursor.');
    return { notifications: this.state.notifications.filter(notification => notification.id > after), latest: this.state.notificationSequence };
  }
  referralUser(state, phone) {
    const existing = state.referrals.users[phone];
    if (existing && /^[0-9]{3}$/.test(existing.code)) {
      existing.code = existing.code.toLowerCase();
      return existing;
    }
    const used = new Set(Object.values(state.referrals.users).map(user => user.code.toLowerCase()));
    const start = randomInt(1000);
    let code;
    for (let offset = 0; offset < 1000; offset++) {
      const candidate = String((start + offset) % 1000).padStart(3, '0');
      if (!used.has(candidate)) { code = candidate; break; }
    }
    if (!code) throw new BillingError('All 1,000 referral codes are in use. Contact the administrator.', 503);
    if (existing) { existing.code = code; return existing; }
    const deviceHashes = new Set(Object.entries(state.devices).filter(([, device]) => device.phone === phone).map(([id]) => id));
    const paid = Object.values(state.payments).some(payment => deviceHashes.has(payment.deviceHash));
    return state.referrals.users[phone] = { code, firstPaidAt: paid ? this.clock() : null, referredBy: null, rewardedAt: null };
  }
  referralIdentity({ phone, deviceId }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || !/^[a-f0-9]{64}$/.test(deviceId || '') || /^0+$/.test(deviceId)) throw new BillingError('Invalid app identity.');
    return hash(deviceId);
  }
  registerReferral(options) {
    const deviceHash = this.referralIdentity(options), { phone } = options;
    if (options.referralCode !== undefined && typeof options.referralCode !== 'string') throw new BillingError('Enter a valid referral code.');
    const code = typeof options.referralCode === 'string' ? options.referralCode.trim().toLowerCase() : '';
    if (code && !/^[0-9]{3}$/.test(code)) throw new BillingError('Enter a valid referral code with three digits, for example 231.');
    return this.change(state => {
      const device = state.devices[deviceHash];
      if (device && device.phone !== phone) throw new BillingError('This installation belongs to another number.', 403);
      const known = !!state.referrals.users[phone];
      const existing = Object.values(state.devices).some(row => row.phone === phone);
      const owner = code ? Object.entries(state.referrals.users).find(([, row]) => row.code.toLowerCase() === code)?.[0] : null;
      if (code && !owner) throw new BillingError('Referral code was not found. Check the code or continue without it.');
      if (owner === phone) throw new BillingError('You cannot refer yourself.');
      const account = this.referralUser(state, phone);
      if (code) {
        if (known || existing || account.firstPaidAt) {
          if (account.referredBy !== owner) throw new BillingError('A referral code can only be used when registering a new user.', 409);
        } else account.referredBy = owner;
      }
      if (!device) state.devices[deviceHash] = { phone, companyName: '', email: '', joinedAt: this.clock(), lastSeenAt: this.clock(), expiresAt: 0 };
      return this.referralDetails(state, phone);
    });
  }
  referralDetails(state, phone) {
    const account = state.referrals.users[phone];
    const qualified = Object.values(state.referrals.users).filter(user => user.referredBy === phone && user.rewardedAt).length;
    const rewards = Object.values(state.referrals.bonuses).filter(bonus => bonus.phone === phone);
    return { code: account.code, referredByCode: account.referredBy ? this.referralUser(state, account.referredBy).code : null,
      awaitingFirstPayment: !!account.referredBy && !account.firstPaidAt, qualifiedReferrals: qualified, earnedDays: rewards.length * 3 };
  }
  referralRewards(options) {
    const deviceHash = this.referralIdentity(options);
    if (this.state.devices[deviceHash]?.phone !== options.phone) throw new BillingError('Register this installation before checking rewards.', 403);
    return { phone: options.phone, deviceHash, serverNow: this.clock(), pricePesewas: this.state.pricePesewas,
      bonuses: Object.values(this.state.referrals.bonuses).filter(bonus => bonus.phone === options.phone && bonus.deviceHash === deviceHash) };
  }
  dashboard() {
    const now = this.clock(), grouped = new Map();
    for (const device of Object.values(this.state.devices)) {
      const reported = device.reportedAt !== undefined && (!device.lastVerifiedAt || device.reportedAt > device.lastVerifiedAt);
      const expiry = reported ? device.reportedExpiresAt : device.expiresAt;
      const source = reported ? 'APP_REPORTED' : device.lastVerifiedAt ? 'PAYMENT_VERIFIED' : 'UNKNOWN';
      const user = grouped.get(device.phone) || { phone: device.phone, companyName: '', email: '', joinedAt: device.joinedAt, lastSeenAt: 0, expiresAt: 0, premiumSource: 'UNKNOWN', installations: 0 };
      user.joinedAt = Math.min(user.joinedAt, device.joinedAt);
      if (device.lastSeenAt >= user.lastSeenAt) { user.companyName = device.companyName; user.email = device.email || ''; }
      user.lastSeenAt = Math.max(user.lastSeenAt, device.lastSeenAt);
      if (expiry > user.expiresAt || user.premiumSource === 'UNKNOWN') { user.expiresAt = expiry; user.premiumSource = source; }
      user.installations++;
      grouped.set(device.phone, user);
    }
    const users = [...grouped.values()].map(user => {
      const referral = this.state.referrals.users[user.phone];
      return {
        ...user,
        referralCode: referral?.code ?? null,
        referredByCode: referral?.referredBy ? this.state.referrals.users[referral.referredBy]?.code ?? null : null,
        daysLeft: user.expiresAt > now ? Math.ceil((user.expiresAt - now) / DAY) : 0,
        active: user.lastSeenAt > now - DAY,
        premium: user.premiumSource === 'UNKNOWN' ? 'UNKNOWN' : user.expiresAt > now ? 'ACTIVE' : user.expiresAt ? 'EXPIRED' : 'UNPAID'
      };
    }).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return { pricePesewas: this.state.pricePesewas, serverNow: now, activityWindowHours: 24,
      totals: { users: users.length, active: users.filter(user => user.active).length, premium: users.filter(user => user.premium === 'ACTIVE').length },
      users, pendingManualPayments: this.pendingManualPayments() };
  }
}
