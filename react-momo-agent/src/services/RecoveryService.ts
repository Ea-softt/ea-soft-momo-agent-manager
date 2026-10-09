import { Capacitor, registerPlugin } from '@capacitor/core';
import { premiumServerUrl } from './PremiumService';
import type { AuthStatus } from './AuthService';
import { networkRequest } from './networkRequest';
import { isPaymentCapability } from './paymentCapability';

interface RecoveryNative {
  startPaidRecovery(options: { server: string; phone: string; email: string }): Promise<PendingRecovery>;
  getRecoveryDeviceIdentity(): Promise<{ deviceId: string }>;
  openRecoveryCheckout(options: { url: string }): Promise<void>;
  completePaidRecovery(options: { server: string; phone: string; recoveryToken: string; newPassword: string }): Promise<AuthStatus>;
}
const native = registerPlugin<RecoveryNative>('AgentAuth');
export interface PendingRecovery { phone: string; recoveryToken: string; url: string; pricePesewas: number }
const key = 'momo_paid_password_recovery';
async function request<T>(path: string, body: object): Promise<T> {
  if (!premiumServerUrl || new URL(premiumServerUrl).protocol !== 'https:') throw new Error('Recovery needs the configured secure billing server.');
  const result = await networkRequest(`${premiumServerUrl}${path}`, { method: 'POST', signal: AbortSignal.timeout(25_000), cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const value = await result.json();
  if (!result.ok) throw new Error(value.error || 'Could not recover access.');
  return value as T;
}
async function deviceId() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') throw new Error('Use the installed Android app for paid password recovery.');
  return (await native.getRecoveryDeviceIdentity()).deviceId;
}
export const RecoveryService = {
  saved(phone: string): PendingRecovery | null {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      if (!value || (phone && value.phone !== phone) || !/^0[0-9]{9}$/.test(value.phone) || !isPaymentCapability(value.recoveryToken)) return null;
      return value;
    } catch { return null; }
  },
  async start(phone: string, email: string) {
    await deviceId();
    const value = await native.startPaidRecovery({ server: premiumServerUrl, phone, email });
    if (value.phone !== phone || !isPaymentCapability(value.recoveryToken) || !Number.isSafeInteger(value.pricePesewas) || value.pricePesewas <= 0) throw new Error('Invalid recovery checkout.');
    const url = new URL(value.url);
    if (url.protocol !== 'https:' || url.hostname !== 'checkout.paystack.com') throw new Error('Invalid recovery payment address.');
    // Retain only the opaque, short-lived payment proof; never retain a password.
    localStorage.setItem(key, JSON.stringify(value));
    await native.openRecoveryCheckout({ url: value.url });
    return value;
  },
  async open(pending: PendingRecovery) { await native.openRecoveryCheckout({ url: pending.url }); },
  async verify(pending: PendingRecovery) {
    return request<{ paid: boolean }>('/recovery/verify', { phone: pending.phone, recoveryToken: pending.recoveryToken, deviceId: await deviceId() });
  },
  async complete(pending: PendingRecovery, newPassword: string) {
    const result = await native.completePaidRecovery({ server: premiumServerUrl, phone: pending.phone, recoveryToken: pending.recoveryToken, newPassword });
    if (!result.authenticated || result.phone !== pending.phone) throw new Error('Could not unlock recovered records.');
    try { localStorage.removeItem(key); } catch { /* A completed proof cannot change a different password. */ }
    return result;
  }
};
