import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, createHmac, timingSafeEqual, scrypt } from 'node:crypto';
import { promisify } from 'node:util';

export const DAY = 86_400_000;
export const MONTH = 30 * DAY;
const hashToken = token => createHash('sha256').update(token).digest('hex');
const derive = promisify(scrypt);
export class BillingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function verifyWebhook(body, signature, secret) {
  if (!/^[a-f0-9]{128}$/i.test(signature || '')) return false;
  const expected = createHmac('sha512', secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
export function accessFor(account, now, price) {
  const expiresAt = Math.max(account.trial_end, account.paid_until);
  const remaining = Math.max(0, expiresAt - now);
  return { phone: account.phone, serverNow: now, expiresAt, trialEndsAt: account.trial_end,
    active: remaining > 0, plan: account.paid_until > account.trial_end ? 'PREMIUM' : 'TRIAL',
    reminder: remaining > 0 && remaining <= 5 * DAY, pricePesewas: price, currency: 'GHS', periodDays: 30 };
}

/** This database, rather than installation/device storage, owns the trial and renewals. */
export class BillingStore {
  constructor(path, { price = 550, clock = Date.now, paystack } = {}) {
    if (!Number.isSafeInteger(price) || price <= 0) throw new Error('Invalid Premium price');
    this.price = price; this.clock = clock; this.paystack = paystack;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, phone TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL,
        password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL, trial_end INTEGER NOT NULL, paid_until INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS payments (
        reference TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
        amount INTEGER NOT NULL, currency TEXT NOT NULL, created_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', transaction_id TEXT UNIQUE, credited_at INTEGER);
    `);
  }
  close() { this.db.close(); }
  account(id) { return this.db.prepare('SELECT * FROM accounts WHERE id=?').get(id); }
  access(id) { return accessFor(this.account(id), this.clock(), this.price); }
  async passwordHash(password, salt) {
    return (await derive(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 })).toString('hex');
  }
  validateCredentials(phone, password) {
    if (!/^0[0-9]{9}$/.test(phone || '') || typeof password !== 'string' || password.length < 8 || password.length > 128)
      throw new BillingError('Use your 10-digit sign-in number and a password of 8–128 characters.');
  }
  session(id) {
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hashToken(token), id, this.clock() + 365 * DAY);
    return { token, access: this.access(id) };
  }
  authenticate(token) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) throw new BillingError('Sign in to your Premium account again.', 401);
    const session = this.db.prepare('SELECT account_id FROM sessions WHERE token_hash=? AND expires_at>?').get(hashToken(token), this.clock());
    if (!session) throw new BillingError('Sign in to your Premium account again.', 401);
    return session.account_id;
  }
  async register({ phone, password, email }) {
    this.validateCredentials(phone, password);
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new BillingError('Enter an email address for payment receipts.');
    email = email.trim().toLowerCase();
    const salt = randomBytes(32).toString('hex');
    const hash = await this.passwordHash(password, salt);
    const id = randomUUID(), now = this.clock();
    try {
      this.db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?,?,0)').run(id, phone, email, salt, hash, now, now + MONTH);
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint')) throw new BillingError('A Premium account already uses this phone or email. Choose Sign in to restore access.', 409);
      throw error;
    }
    return this.session(id);
  }
  async login({ phone, password }) {
    this.validateCredentials(phone, password);
    const account = this.db.prepare('SELECT * FROM accounts WHERE phone=?').get(phone);
    // Spend the same password-hashing work when an account does not exist.
    const actual = await this.passwordHash(password, account?.password_salt || '0'.repeat(64));
    if (!account || !timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(account.password_hash, 'hex')))
      throw new BillingError('Premium phone number or password is incorrect.', 401);
    return this.session(account.id);
  }
  async checkout(id, callbackUrl) {
    const account = this.account(id), reference = `MAM-${randomBytes(18).toString('hex')}`;
    this.db.prepare('INSERT INTO payments(reference,account_id,amount,currency,created_at) VALUES (?,?,?,?,?)')
      .run(reference, id, this.price, 'GHS', this.clock());
    try {
      const result = await this.paystack('/transaction/initialize', {
        email: account.email, amount: this.price, currency: 'GHS', reference,
        callback_url: callbackUrl, channels: ['mobile_money', 'card'], metadata: { account_id: id, purpose: 'premium_30_days' }
      });
      const url = new URL(result.authorization_url);
      if (url.protocol !== 'https:' || url.hostname !== 'checkout.paystack.com') throw new Error('Invalid checkout address');
      return { reference, url: url.href };
    } catch (error) {
      this.db.prepare("UPDATE payments SET status='initialization_failed' WHERE reference=?").run(reference);
      throw error;
    }
  }
  credit(reference, payment) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const order = this.db.prepare('SELECT * FROM payments WHERE reference=?').get(reference);
      if (!order) throw new BillingError('Unknown payment reference.', 404);
      if (order.credited_at != null) { this.db.exec('COMMIT'); return false; }
      if (payment.status !== 'success') { this.db.exec('COMMIT'); return false; }
      if (payment.reference !== reference || payment.amount !== order.amount || payment.currency !== order.currency ||
          !payment.id || String(payment.metadata?.account_id) !== order.account_id)
        throw new BillingError('Payment details do not match this Premium order.', 422);
      const account = this.account(order.account_id), now = this.clock();
      const end = Math.max(now, account.trial_end, account.paid_until) + MONTH;
      this.db.prepare("UPDATE payments SET status='success', transaction_id=?, credited_at=? WHERE reference=?")
        .run(String(payment.id), now, reference);
      this.db.prepare('UPDATE accounts SET paid_until=? WHERE id=?').run(end, order.account_id);
      this.db.exec('COMMIT'); return true;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  async verify(reference, id) {
    const order = this.db.prepare('SELECT * FROM payments WHERE reference=?').get(reference);
    if (!order || (id && order.account_id !== id)) throw new BillingError('Unknown payment reference.', 404);
    if (order.credited_at == null) {
      const result = await this.paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
      this.credit(reference, result);
    }
    return this.access(order.account_id);
  }
  async verifyPending(id) {
    const orders = this.db.prepare("SELECT reference FROM payments WHERE account_id=? AND credited_at IS NULL AND status='pending' ORDER BY created_at DESC LIMIT 5").all(id);
    // Webhooks normally credit immediately; this recovers a missed webhook or a closed browser.
    for (const order of orders) await this.verify(order.reference, id);
    return this.access(id);
  }
}
