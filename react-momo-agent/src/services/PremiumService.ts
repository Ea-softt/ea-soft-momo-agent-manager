import { Capacitor, registerPlugin } from '@capacitor/core';
import { validateAccess, type PremiumAccess } from './premiumAccess';
import { OfflinePremium } from './offlinePremium';
export { premiumRemaining } from './premiumAccess';
export type { PremiumAccess } from './premiumAccess';

interface PremiumNative {
  getPremiumClock(): Promise<{ milliseconds: number }>;
  loadPremiumAccess(): Promise<{ access: PremiumAccess | null }>;
  confirmOfflineMtnPremiumPayment(options: { phone: string; pricePesewas: number; startedAtMs: number; smsId: string }): Promise<{ access: PremiumAccess | null }>;
}
const native = registerPlugin<PremiumNative>('AgentAuth');
const android = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
let previewAccess: OfflinePremium | undefined;
const preview = () => previewAccess ??= new OfflinePremium(localStorage, Date.now, () => performance.now(), crypto.randomUUID());

export const PremiumService = {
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
  clock: async () => android() ? (await native.getPremiumClock()).milliseconds : performance.now(),
  async offlineAccess(phone: string) {
    const access = android() ? (await native.loadPremiumAccess()).access : preview().load(phone);
    return access ? validateAccess(access, phone) : null;
  }
};
