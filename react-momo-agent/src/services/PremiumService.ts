import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { validateAccess, type PremiumAccess } from './premiumAccess';
import { OfflinePremium } from './offlinePremium';
import { isPurchaseSession } from './paymentCapability';
import { createPurchaseCheckout } from './purchaseCheckout';
import { networkRequest } from './networkRequest.ts';
export { premiumRemaining } from './premiumAccess';
export type { PremiumAccess } from './premiumAccess';

interface PremiumNative {
  addListener(event: 'appResumed', callback: () => void): Promise<PluginListenerHandle>;
  getPremiumDeviceIdentity(): Promise<{ deviceId: string }>;
  openPremiumCheckout(options: { url: string }): Promise<void>;
  getPremiumClock(): Promise<{ milliseconds: number }>;
  loadPremiumAccess(): Promise<{ access: PremiumAccess | null }>;
  confirmPremiumPurchase(options: { server: string; phone: string; purchaseToken: string }): Promise<{ paid: boolean; access?: PremiumAccess }>;
  confirmManualPremiumPurchase(options: { server: string; phone: string; claimToken: string }): Promise<{ status: string; access?: PremiumAccess }>;
  confirmOfflineMtnPremiumPayment(options: { phone: string; pricePesewas: number; startedAtMs: number; smsId: string }): Promise<{ access: PremiumAccess | null }>;
  syncReferralRewards(options: { server: string; phone: string }): Promise<{ access: PremiumAccess | null }>;
}
const native = registerPlugin<PremiumNative>('AgentAuth');
const android = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
const environment = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env;
const configuredUrl = environment.VITE_PREMIUM_API_URL?.trim() || '';
export const premiumConfigured = !!configuredUrl;
export const premiumServerUrl = configuredUrl.replace(/\/$/, '');
let previewAccess: OfflinePremium | undefined;
const preview = () => previewAccess ??= new OfflinePremium(localStorage, Date.now, () => performance.now(), crypto.randomUUID());

export class PremiumError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
async function phoneDeviceId() {
  if (!android()) throw new Error('Use the installed Android app for payment.');
  const deviceId = (await native.getPremiumDeviceIdentity()).deviceId;
  if (!/^[a-f0-9]{64}$/.test(deviceId) || /^0+$/.test(deviceId)) throw new Error('This installation could not be identified for payment.');
  return deviceId;
}
async function manualPaymentRequest<T>(path: string, body: object): Promise<T> {
  if (!premiumServerUrl || new URL(premiumServerUrl).protocol !== 'https:') throw new Error('Premium requires a secure billing server.');
  const response = await networkRequest(`${premiumServerUrl}${path}`, {
    method: 'POST', signal: AbortSignal.timeout(15_000), cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new PremiumError(result?.error || 'Could not reach the billing server.', response.status);
  return result as T;
}
export const PremiumService = {
  async syncReferralRewards(phone: string) {
    if (!android()) return null;
    const result = await native.syncReferralRewards({ server: premiumServerUrl, phone });
    return result.access ? validateAccess(result.access, phone) : null;
  },
  async deviceIdentity() {
    if (android()) return phoneDeviceId();
    const key = 'momo_reporting_installation';
    let deviceId = localStorage.getItem(key);
    if (!deviceId || !/^[a-f0-9]{64}$/.test(deviceId)) {
      deviceId = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(key, deviceId);
    }
    return deviceId;
  },
  async onResume(callback: () => void): Promise<PluginListenerHandle> {
    return android() ? native.addListener('appResumed', callback) : { remove: async () => {} };
  },
  async startPurchase(phone: string) {
    const deviceId = await phoneDeviceId();
    return createPurchaseCheckout(premiumServerUrl, phone, deviceId);
  },
  async startManualPurchase(phone: string) {
    const deviceId = await phoneDeviceId();
    const result = await manualPaymentRequest<{ claimToken: string; pricePesewas: number; recipient: string; expiresAt: number }>(
      '/purchase/manual/start', { phone, deviceId });
    if (!/^[A-Za-z0-9_-]{43}$/.test(result.claimToken) || !Number.isSafeInteger(result.pricePesewas) ||
        result.pricePesewas <= 0 || result.recipient !== '0541021978' || !Number.isSafeInteger(result.expiresAt))
      throw new Error('The billing server returned invalid payment details.');
    return result;
  },
  async submitManualPurchase(phone: string, claimToken: string, transactionId: string) {
    const deviceId = await phoneDeviceId();
    if (!/^[A-Za-z0-9_-]{43}$/.test(claimToken) || !/^[0-9]{8,20}$/.test(transactionId))
      throw new Error('Invalid carrier payment details.');
    return manualPaymentRequest<{ status: string }>('/purchase/manual/submit', { phone, deviceId, claimToken, transactionId });
  },
  async verifyManualPurchase(phone: string, claimToken: string) {
    if (!android()) throw new Error('Use the installed Android app for payment.');
    if (!/^[A-Za-z0-9_-]{43}$/.test(claimToken)) throw new PremiumError('Payment session expired. Start payment again.', 410);
    let result;
    try {
      result = await native.confirmManualPremiumPurchase({ server: premiumServerUrl, phone, claimToken });
    } catch (cause) {
      const error = cause as { message?: string; code?: string };
      throw new PremiumError(error.message || 'Could not check payment review status.', Number(error.code) || 502);
    }
    if (!['started', 'pending_review', 'approved', 'rejected', 'expired'].includes(result.status))
      throw new Error('The billing server returned an invalid review status.');
    if (result.status !== 'approved') return { status: result.status, access: null };
    if (!result.access) throw new Error('The approved payment did not include Premium access.');
    const access = validateAccess(result.access, phone);
    if (!access.active || access.plan !== 'PREMIUM') throw new Error('Approved Premium access has expired.');
    return { status: result.status, access };
  },
  async confirmOfflineMtnPremiumPayment(phone: string, pricePesewas: number, startedAtMs: number, smsId: string) {
    if (!android()) throw new Error('Use the installed Android app to confirm an offline MTN payment.');
    if (!/^0[0-9]{9}$/.test(phone) || !Number.isSafeInteger(pricePesewas) || pricePesewas <= 0 ||
        !Number.isSafeInteger(startedAtMs) || !/^inbox-[0-9]+$/.test(smsId))
      throw new Error('Invalid offline MTN payment confirmation.');
    const result = await native.confirmOfflineMtnPremiumPayment({ phone, pricePesewas, startedAtMs, smsId });
    if (!result.access) return null;
    const access = validateAccess(result.access, phone);
    if (!access.active || access.plan !== 'PREMIUM') throw new Error('Offline Premium access has expired.');
    return access;
  },
  async verifyPurchase(phone: string, purchaseToken: string) {
    if (!android()) throw new Error('Use the installed Android app for payment.');
    if (!isPurchaseSession(purchaseToken)) throw new PremiumError('Payment session expired. Start payment again.', 410);
    let result;
    try {
      // Native code verifies against the allowlisted gateway before updating protected local days.
      result = await native.confirmPremiumPurchase({ server: premiumServerUrl, phone, purchaseToken });
    } catch (cause) {
      const error = cause as { message?: string; code?: string };
      throw new PremiumError(error.message || 'Could not verify payment.', Number(error.code) || 502);
    }
    if (!result.paid) return null;
    if (!result.access) throw new Error('Could not verify this payment.');
    const access = validateAccess(result.access, phone);
    if (!access.active || access.plan !== 'PREMIUM') throw new Error('Paid access has expired.');
    return access;
  },
  async openPurchase(urlString: string) {
    const url = new URL(urlString);
    if (url.protocol !== 'https:' || !(url.hostname === 'checkout.paystack.com' || (url.hostname === 'paystack.com' && url.pathname.startsWith('/pay/'))))
      throw new Error('Invalid payment address.');
    if (android()) await native.openPremiumCheckout({ url: url.href });
    else throw new Error('Use the installed Android app for payment.');
  },
  clock: async () => android() ? (await native.getPremiumClock()).milliseconds : performance.now(),
  async offlineAccess(phone: string) {
    const access = android() ? (await native.loadPremiumAccess()).access : preview().load(phone);
    return access ? validateAccess(access, phone) : null;
  }
};
