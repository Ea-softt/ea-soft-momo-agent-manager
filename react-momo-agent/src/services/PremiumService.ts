import { Capacitor, registerPlugin } from '@capacitor/core';
import { validateAccess, type PremiumAccess } from './premiumAccess';
import { OfflinePremium } from './offlinePremium';
export { premiumRemaining } from './premiumAccess';
export type { PremiumAccess } from './premiumAccess';
interface PremiumNative {
  getPremiumCredential(options: { server: string }): Promise<{ token: string }>;
  setPremiumCredential(options: { server: string; token: string }): Promise<void>;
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
let token = '';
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
  const response = await fetch(`${server}${path}`, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20_000), cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw new PremiumError(result.error || 'Could not check Premium access.', response.status);
  return result as T;
}
const credentialKey = (phone: string) => `premium_credential:${server}:${phone}`;
export const PremiumService = {
  // Android elapsedRealtime includes deep sleep; the editable device date is never used.
  clock: async () => android() ? (await native.getPremiumClock()).milliseconds : performance.now(),
  async offlineAccess(phone: string) {
    const access = android() ? (await native.loadPremiumAccess()).access : preview().load(phone);
    return access ? validateAccess(access, phone) : null;
  },
  async restore(phone: string) {
    token = android() ? (await native.getPremiumCredential({ server })).token : localStorage.getItem(credentialKey(phone)) || '';
    return !!token;
  },
  async authenticate(phone: string, password: string, email?: string) {
    const result = await request<{ token: string; access: PremiumAccess }>(email === undefined ? '/auth/login' : '/auth/register', { phone, password, ...(email === undefined ? {} : { email }) });
    const access = validateAccess(result.access, phone);
    if (!/^[A-Za-z0-9_-]{43}$/.test(result.token)) throw new Error('Could not save Premium sign-in.');
    if (android()) await native.setPremiumCredential({ server, token: result.token });
    else localStorage.setItem(credentialKey(phone), result.token);
    token = result.token;
    return saveAccess(phone, access);
  },
  async clear(phone: string) {
    token = '';
    if (android()) await native.setPremiumCredential({ server, token: '' });
    else localStorage.removeItem(credentialKey(phone));
  },
  verify: async (phone: string) => saveAccess(phone, validateAccess(await request<PremiumAccess>('/payments/verify', {}), phone)),
  async pay() {
    const checkout = await request<{ url: string }>('/payments/initialize', {});
    const url = new URL(checkout.url);
    if (url.protocol !== 'https:' || url.hostname !== 'checkout.paystack.com') throw new Error('Invalid payment address.');
    if (android()) await native.openPremiumCheckout({ url: url.href });
    else {
      const opened = window.open(url.href, '_blank');
      if (!opened) throw new Error('Allow the payment browser window, then try again.');
      opened.opener = null;
    }
  }
};
