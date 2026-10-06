import { Capacitor, registerPlugin } from '@capacitor/core';
import { validateAccess, isNewPaidPeriod, type PremiumAccess } from './premiumAccess';
import { OfflinePremium } from './offlinePremium';
import { networkRequest } from './networkRequest';
export { premiumRemaining } from './premiumAccess';
export type { PremiumAccess } from './premiumAccess';
interface PremiumNative {
  getPremiumCredential(options: { server: string }): Promise<{ token: string; deviceBound: boolean }>;
  setPremiumCredential(options: { server: string; token: string; deviceBound?: boolean }): Promise<void>;
  getPremiumDeviceIdentity(): Promise<{ deviceId: string }>;
  openPremiumCheckout(options: { url: string }): Promise<void>;
  getPremiumClock(): Promise<{ milliseconds: number }>;
  loadPremiumAccess(): Promise<{ access: PremiumAccess | null }>;
  savePremiumAccess(options: { access: PremiumAccess }): Promise<void>;
}
const native = registerPlugin<PremiumNative>('AgentAuth');
const android = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
const environment = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env;
const configuredUrl = environment.VITE_PREMIUM_API_URL?.trim() || '';
export const premiumConfigured = !!configuredUrl;
const server = configuredUrl.replace(/\/$/, '');
export const premiumServerUrl = server;
let token = '';
let deviceBound = false;
let previewAccess: OfflinePremium | undefined;
const preview = () => previewAccess ??= new OfflinePremium(localStorage, Date.now, () => performance.now(), crypto.randomUUID());
async function saveAccess(phone: string, access: PremiumAccess) {
  validateAccess(access, phone);
  if (android()) await native.savePremiumAccess({ access }); else preview().save(phone, access);
  return access;
}
export class PremiumError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
async function request<T>(path: string, body?: object): Promise<T> {
  if (!server || new URL(server).protocol !== 'https:') throw new Error('Premium requires a secure billing server.');
  const response = await networkRequest(`${server}${path}`, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20_000), cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw new PremiumError(result.error || 'Could not check Premium access.', response.status);
  return result as T;
}
const credentialKey = (phone: string) => `premium_credential:${server}:${phone}`;
async function phoneDeviceId() {
  const deviceId = (await native.getPremiumDeviceIdentity()).deviceId;
  if (!/^[a-f0-9]{64}$/.test(deviceId) || /^0+$/.test(deviceId)) throw new Error('This phone could not be identified for activation.');
  return deviceId;
}
async function retainCredential(phone: string, value: string, bound: boolean) {
  if (android()) await native.setPremiumCredential({ server, token: value, deviceBound: bound });
  else localStorage.setItem(credentialKey(phone), value);
  token = value; deviceBound = bound;
}
export const PremiumService = {
  async startPurchase(phone: string) {
    return request<{ url: string; purchaseToken: string }>('/purchase/start', { phone, deviceId: await phoneDeviceId() });
  },
  async verifyPurchase(phone: string, purchaseToken: string) {
    const result = await request<{ paid: boolean; token?: string; access?: PremiumAccess; deviceBound?: boolean; recoveryEnabled?: boolean }>(
      '/purchase/verify', { phone, purchaseToken, deviceId: await phoneDeviceId() });
    if (!result.paid) return null;
    if (!result.access || !result.token || !/^[A-Za-z0-9_-]{43}$/.test(result.token) || result.deviceBound !== true || result.recoveryEnabled !== true)
      throw new Error('Could not verify this payment.');
    const access = validateAccess(result.access, phone);
    if (!access.active || access.plan !== 'PREMIUM') throw new Error('Paid access has expired.');
    await retainCredential(phone, result.token, true);
    return saveAccess(phone, access);
  },
  async openPurchase(urlString: string) {
    const url = new URL(urlString);
    if (url.protocol !== 'https:' || !(url.hostname === 'checkout.paystack.com' || (url.hostname === 'paystack.com' && url.pathname.startsWith('/pay/'))))
      throw new Error('Invalid payment address.');
    if (android()) await native.openPremiumCheckout({ url: url.href });
    else throw new Error('Use the installed Android app for payment.');
  },
  isDeviceBound: () => !android() || deviceBound,
  // Android elapsedRealtime includes deep sleep; the editable device date is never used.
  clock: async () => android() ? (await native.getPremiumClock()).milliseconds : performance.now(),
  async offlineAccess(phone: string) {
    const access = android() ? (await native.loadPremiumAccess()).access : preview().load(phone);
    return access ? validateAccess(access, phone) : null;
  },
  async restore(phone: string) {
    if (android()) { const saved = await native.getPremiumCredential({ server }); token = saved.token; deviceBound = !!saved.deviceBound; }
    else { token = localStorage.getItem(credentialKey(phone)) || ''; deviceBound = false; }
    return !!token;
  },
  async authenticate(phone: string, password: string, email?: string, register = email !== undefined, saveOffline = true) {
    if (register && !android()) throw new Error('Activate a new trial in the installed Android app.');
    const deviceId = android() ? await phoneDeviceId() : undefined;
    const result = await request<{ token: string; access: PremiumAccess; deviceBound?: boolean; recoveryEnabled?: boolean }>(register ? '/auth/register' : '/auth/login', { phone, password,
      ...(deviceId === undefined ? {} : { deviceId }), ...(email === undefined ? {} : { email }) });
    const access = validateAccess(result.access, phone);
    if (android() && (result.deviceBound !== true || result.recoveryEnabled !== true)) throw new Error('Update the billing server to enable device and recovery protection, then activate again.');
    if (!/^[A-Za-z0-9_-]{43}$/.test(result.token)) throw new Error('Could not save Premium sign-in.');
    await retainCredential(phone, result.token, android());
    return saveOffline ? saveAccess(phone, access) : access;
  },
  async clear(phone: string) {
    token = '';
    deviceBound = false;
    if (android()) await native.setPremiumCredential({ server, token: '' });
    else localStorage.removeItem(credentialKey(phone));
  },
  async verify(phone: string, minimumExpiry?: number, saveOffline = true) {
    const retain = async (access: PremiumAccess) => {
      if (minimumExpiry !== undefined && !isNewPaidPeriod(access, minimumExpiry)) {
        throw new PremiumError('Complete a new payment to unlock Premium on this installation.', 402);
      }
      return saveOffline ? saveAccess(phone, access) : access;
    };
    if (android() && !deviceBound) {
      const result = await request<PremiumAccess & { deviceBound?: boolean; recoveryEnabled?: boolean }>('/device/bind', { deviceId: await phoneDeviceId() });
      if (result.deviceBound !== true || result.recoveryEnabled !== true) throw new Error('Update the billing server to register this phone for recovery.');
      const access = validateAccess(result, phone);
      await retainCredential(phone, token, true);
      return retain(access);
    }
    return retain(validateAccess(await request<PremiumAccess>('/payments/verify', {}), phone));
  },
  async pay(email?: string) {
    const checkout = await request<{ url: string }>('/payments/initialize', { direct: true, ...(email === undefined ? {} : { email }) });
    const url = new URL(checkout.url);
    if (url.protocol !== 'https:' || !(url.hostname === 'checkout.paystack.com' || (url.hostname === 'paystack.com' && url.pathname.startsWith('/pay/')))) throw new Error('Invalid payment address.');
    if (android()) await native.openPremiumCheckout({ url: url.href });
    else {
      const opened = window.open(url.href, '_blank');
      if (!opened) throw new Error('Allow the payment browser window, then try again.');
      opened.opener = null;
    }
  }
};
