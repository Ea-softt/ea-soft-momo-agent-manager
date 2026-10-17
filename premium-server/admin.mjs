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
    this.state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, pricePesewas: price, devices: {}, payments: {} };
    if (this.state.version !== 1 || !Number.isSafeInteger(this.state.pricePesewas) || this.state.pricePesewas <= 0 || !this.state.devices || !this.state.payments)
      throw new Error('Admin registry is invalid; restore its backup before starting.');
    this.writes = Promise.resolve();
    this.state.referrals ??= { users: {}, bonuses: {} };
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
  heartbeat({ phone, deviceId, companyName = '', email, premiumRemainingMs }) {
    if (!/^0[0-9]{9}$/.test(phone || '') || !/^[a-f0-9]{64}$/.test(deviceId || '') || /^0+$/.test(deviceId)) throw new BillingError('Invalid app identity.');
    if (typeof companyName !== 'string' || companyName.length > 250) throw new BillingError('Invalid company name.');
    if (email !== undefined && (typeof email !== 'string' || email.trim().length > 250 || (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())))) throw new BillingError('Invalid email address.');
    if (premiumRemainingMs !== undefined && (!Number.isSafeInteger(premiumRemainingMs) || premiumRemainingMs < 0 || premiumRemainingMs > 36500 * DAY)) throw new BillingError('Invalid Premium status report.');
    const deviceHash = hash(deviceId), now = this.clock();
    return this.change(state => {
      const previous = state.devices[deviceHash];
      if (previous && previous.phone !== phone) throw new BillingError('This installation belongs to another number.', 403);
      state.devices[deviceHash] = { ...previous, phone, companyName, email: email === undefined ? previous?.email || '' : email.trim(), joinedAt: previous?.joinedAt || now, lastSeenAt: now, expiresAt: previous?.expiresAt || 0 };
      if (premiumRemainingMs !== undefined) Object.assign(state.devices[deviceHash], { reportedExpiresAt: premiumRemainingMs ? now + premiumRemainingMs : 0, reportedAt: now });
      return { recorded: true };
    });
  }
  recordPayment(options, access) {
    const deviceHash = hash(options.deviceId), now = this.clock();
    return this.change(state => {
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
    });
  }
  referralUser(state, phone) {
    const existing = state.referrals.users[phone];
    if (existing && /^momo-[0-9]{3}$/i.test(existing.code)) {
      existing.code = existing.code.toLowerCase();
      return existing;
    }
    const used = new Set(Object.values(state.referrals.users).map(user => user.code.toLowerCase()));
    const start = randomInt(1000);
    let code;
    for (let offset = 0; offset < 1000; offset++) {
      const candidate = `momo-${String((start + offset) % 1000).padStart(3, '0')}`;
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
    if (code && !/^momo-[0-9]{3}$/.test(code)) throw new BillingError('Enter a valid referral code, for example momo-231.');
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
    const users = [...grouped.values()].map(user => ({ ...user, active: user.lastSeenAt > now - DAY, premium: user.premiumSource === 'UNKNOWN' ? 'UNKNOWN' : user.expiresAt > now ? 'ACTIVE' : user.expiresAt ? 'EXPIRED' : 'UNPAID' })).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return { pricePesewas: this.state.pricePesewas, serverNow: now, activityWindowHours: 24, totals: { users: users.length, active: users.filter(user => user.active).length, premium: users.filter(user => user.premium === 'ACTIVE').length }, users };
  }
}
