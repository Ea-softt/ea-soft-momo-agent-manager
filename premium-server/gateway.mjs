import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const DAY = 86_400_000;
export const MONTH = 30 * DAY;
const hash = value => createHash('sha256').update(value).digest('hex');
function metadata(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function pageReferrerMatches(payment, proof) {
  if (proof.mode !== 'page') return false;
  try {
    const url = new URL(metadata(payment.metadata).referrer);
    return !url.username && !url.password && ['https://paystack.com', 'https://paystack.shop'].includes(url.origin) &&
      [ `/pay/${proof.reference.toLowerCase()}`, `/pay/${proof.reference.toLowerCase()}/` ].includes(url.pathname);
  } catch { return false; }
}
export class BillingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function verifyWebhook(body, signature, secret) {
  if (!/^[a-f0-9]{128}$/i.test(signature || '')) return false;
  return timingSafeEqual(createHmac('sha512', secret).update(body).digest(), Buffer.from(signature, 'hex'));
}

/** No database, receipt cache, accounts, or Premium balances. Paystack owns payments. */
export class PaymentGateway {
  constructor({ secret, price = 550, clock = Date.now, paystack }) {
    if (!secret?.startsWith('sk_')) throw new Error('Set PAYSTACK_SECRET_KEY on the billing server.');
    if (!Number.isSafeInteger(price) || price <= 0) throw new Error('Invalid Premium price');
    this.secret = secret; this.price = price; this.clock = clock; this.paystack = paystack;
  }
  identity({ phone, deviceId }) {
    if (!/^0[0-9]{9}$/.test(phone || '')) throw new BillingError('Enter your 10-digit sign-in number.');
    if (typeof deviceId !== 'string' || !/^[a-f0-9]{64}$/.test(deviceId) || /^0+$/.test(deviceId))
      throw new BillingError('Update the Android app and start payment from this installation.');
    return { phone, deviceHash: hash(deviceId) };
  }
  sign(payload) {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', this.secret).update(`MoMoCheckout:v1:${encoded}`).digest('base64url');
    return `v1.${encoded}.${signature}`;
  }
  proof(options, purpose) {
    const token = purpose === 'premium_recovery' ? options.recoveryToken : options.purchaseToken;
    if (typeof token !== 'string' || token.length > 2048 || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token))
      throw new BillingError('Invalid payment session. Start payment again.', 403);
    const [, encoded, signature] = token.split('.');
    const expected = createHmac('sha256', this.secret).update(`MoMoCheckout:v1:${encoded}`).digest();
    const received = Buffer.from(signature, 'base64url');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new BillingError('Invalid payment session.', 403);
    let value;
    try { value = JSON.parse(Buffer.from(encoded, 'base64url').toString()); }
    catch { throw new BillingError('Invalid payment session.', 403); }
    const identity = this.identity(options);
    if (!value || value.phone !== identity.phone || value.deviceHash !== identity.deviceHash || value.purpose !== purpose ||
        !/^EA-[a-f0-9]{36}$/.test(value.reference || '') || !['page', 'transaction'].includes(value.mode) ||
        !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.expiresAt) ||
        value.expiresAt !== value.createdAt + DAY || !Number.isSafeInteger(value.amount) || value.amount <= 0 || value.currency !== 'GHS')
      throw new BillingError('Payment does not belong to this phone and installation.', 403);
    if (value.expiresAt <= this.clock()) throw new BillingError('Payment session expired. Start payment again.', 410);
    return value;
  }
  metadata(proof) {
    return { order_reference: proof.reference, installation_hash: proof.deviceHash,
      phone_hash: hash(proof.phone), purpose: proof.purpose };
  }
  /** Paystack lists custom_fields under Transaction Details; kept out of metadata() so verification is unchanged. */
  receiptMetadata(proof) {
    const dateParts = new Intl.DateTimeFormat('en-US', {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Accra'
    }).formatToParts(new Date(proof.createdAt));
    const day = dateParts.find(part => part.type === 'day').value;
    const month = dateParts.find(part => part.type === 'month').value;
    const year = dateParts.find(part => part.type === 'year').value;
    const ordinal = Number(day) % 100 >= 11 && Number(day) % 100 <= 13
      ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[Number(day) % 10] || 'th');
    const transactionDate = `${day}${ordinal} ${month}, ${year}`;
    const custom_fields = [
      { display_name: 'Reference', variable_name: 'reference', value: proof.reference },
      { display_name: 'Receipt Number', variable_name: 'receipt_number', value: '10101' },
      { display_name: 'Date', variable_name: 'date', value: transactionDate },
      { display_name: 'Package', variable_name: 'package', value: 'Daily' },
      { display_name: 'Hotspot Profile', variable_name: 'hotspot_profile', value: 'DAILY' },
      { display_name: 'Voucher Username', variable_name: 'voucher_username', value: '947' },
      { display_name: 'Voucher Password', variable_name: 'voucher_password', value: '795' },
      { display_name: 'Phone', variable_name: 'phone', value: `+233${proof.phone.slice(1)}` }
    ];
    return { ...this.metadata(proof), custom_fields };
  }
  async start(options, callbackUrl, purpose) {
    const identity = this.identity(options);
    const direct = purpose === 'premium_recovery';
    const email = typeof options.email === 'string' ? options.email.trim() : '';
    if (direct && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
      throw new BillingError('Enter a valid payment receipt email.');
    const createdAt = this.clock();
    const proof = { ...identity, reference: `EA-${randomBytes(18).toString('hex')}`, purpose,
      mode: direct ? 'transaction' : 'page', amount: this.price, currency: 'GHS', createdAt, expiresAt: createdAt + DAY };
    let url;
    if (direct) {
      const result = await this.paystack('/transaction/initialize', { email, amount: proof.amount, currency: proof.currency,
        reference: proof.reference, callback_url: callbackUrl, channels: ['mobile_money', 'card'], metadata: this.receiptMetadata(proof) });
      const checkout = new URL(result.authorization_url);
      if (checkout.protocol !== 'https:' || checkout.hostname !== 'checkout.paystack.com') throw new BillingError('Invalid payment address.', 502);
      url = checkout.href;
    } else {
      const slug = proof.reference.toLowerCase();
      const page = await this.paystack('/page', { name: 'MoMo Agent Manager Premium',
        description: `GH₵${(proof.amount / 100).toFixed(2)} for 30 days of Premium access`, amount: proof.amount, currency: proof.currency,
        fixed_amount: true, slug, type: 'payment', redirect_url: callbackUrl, metadata: this.receiptMetadata(proof) });
      if (page.slug !== slug) throw new BillingError('Invalid payment page.', 502);
      url = `https://paystack.com/pay/${slug}`;
    }
    const token = this.sign(proof);
    return { url, phone: identity.phone, pricePesewas: proof.amount,
      ...(direct ? { recoveryToken: token } : { purchaseToken: token }) };
  }
  startPurchase(options, callbackUrl) { return this.start(options, callbackUrl, 'premium_30_days'); }
  startRecovery(options, callbackUrl) { return this.start(options, callbackUrl, 'premium_recovery'); }
  async payment(proof) {
    if (proof.mode === 'transaction') return this.paystack(`/transaction/verify/${encodeURIComponent(proof.reference)}`);
    // Paystack collects email on its page. Search its history, then verify the actual transaction.
    const deadline = Date.now() + 12_000;
    for (let page = 1; page <= 10; page++) {
      const transactions = await this.paystack(`/transaction?status=success&perPage=100&page=${page}&from=${encodeURIComponent(new Date(proof.createdAt).toISOString())}`);
      if (!Array.isArray(transactions)) throw new BillingError('Payment lookup is unavailable. Try again shortly.', 502);
      const match = transactions.find(value => metadata(value.metadata).order_reference === proof.reference || pageReferrerMatches(value, proof));
      if (match) {
        if (typeof match.reference !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(match.reference)) throw new BillingError('Invalid payment reference.', 502);
        const verified = await this.paystack(`/transaction/verify/${encodeURIComponent(match.reference)}`);
        if (!verified || verified.reference !== match.reference) throw new BillingError('Invalid payment reference.', 502);
        return verified;
      }
      if (transactions.length < 100) return null;
      if (Date.now() >= deadline) break;
    }
    throw new BillingError('Payment lookup is busy. Check again shortly.', 503);
  }
  async verify(options, purpose) {
    const proof = this.proof(options, purpose);
    const payment = await this.payment(proof);
    if (!payment || payment.status !== 'success') return { paid: false };
    const expected = this.metadata(proof);
    const paymentMetadata = metadata(payment.metadata);
    let metadataMatches = Object.entries(expected).every(([key, value]) => paymentMetadata[key] === value);
    if (!metadataMatches && proof.mode === 'page' && pageReferrerMatches(payment, proof)) {
      // Hosted pages retain checkout metadata on the page, while transactions contain only referrer.
      // Resolve the page through the authenticated API and check its installation-bound checkout.
      const conflicting = Object.entries(expected).some(([key, value]) => key in paymentMetadata && paymentMetadata[key] !== value);
      if (!conflicting) {
        const slug = proof.reference.toLowerCase();
        const page = await this.paystack(`/page/${slug}`);
        const pageMetadata = metadata(page?.metadata);
        metadataMatches = page?.slug === slug && page.amount === proof.amount && page.currency === proof.currency &&
          Object.entries(expected).every(([key, value]) => pageMetadata[key] === value);
      }
    }
    if (!payment.id || payment.amount !== proof.amount || payment.currency !== proof.currency ||
        !metadataMatches ||
        (proof.mode === 'transaction' && payment.reference !== proof.reference))
      throw new BillingError('Payment details do not match this checkout.', 422);
    const paidAt = Date.parse(payment.paid_at || payment.paidAt || '');
    const now = this.clock();
    if (!Number.isSafeInteger(paidAt) || paidAt < proof.createdAt - 5 * 60_000 || paidAt > now + 5 * 60_000)
      throw new BillingError('Payment date could not be verified.', 422);
    const expiresAt = paidAt + MONTH;
    return { paid: true, access: { phone: proof.phone, serverNow: now, expiresAt, trialEndsAt: proof.createdAt,
      active: expiresAt > now, plan: 'PREMIUM', reminder: expiresAt > now && expiresAt - now <= 5 * DAY,
      pricePesewas: proof.amount, currency: 'GHS', periodDays: 30, paymentReference: proof.reference } };
  }
  verifyPurchase(options) { return this.verify(options, 'premium_30_days'); }
  verifyRecovery(options) { return this.verify(options, 'premium_recovery'); }
  async completeRecovery(options) {
    const result = await this.verifyRecovery(options);
    if (!result.paid) throw new BillingError('Complete the Paystack payment before resetting your password.', 402);
    // Password replacement and one-time completion are enforced in private Android storage.
    return { ...result, recovered: true };
  }
}
