import { AdminService, appRequest } from './AdminService';
import { PremiumService } from './PremiumService';

export interface ReferralStatus {
  code: string; referredByCode: string | null; awaitingFirstPayment: boolean;
  qualifiedReferrals: number; earnedDays: number;
}
const signupKey = (phone: string) => `momo_signup_referral:${phone}`;
const statusKey = (phone: string) => `momo_referral_status:${phone}`;
const registrations = new Map<string, Promise<ReferralStatus>>();
export const referralUpdated = 'momo-referral-updated';

export const ReferralService = {
  saveSignup(phone: string, referralCode: string) {
    const code = referralCode.trim().toLowerCase();
    if (code && !/^[0-9]{3}$/.test(code)) throw new Error('Enter a three-digit referral code, for example 231.');
    localStorage.setItem(signupKey(phone), JSON.stringify({ code }));
  },
  pendingCode(phone: string): string | null {
    const raw = localStorage.getItem(signupKey(phone));
    return raw ? JSON.parse(raw).code : null;
  },
  discardPending(phone: string) { localStorage.removeItem(signupKey(phone)); },
  cached(phone: string): ReferralStatus | null {
    try {
      const status = JSON.parse(localStorage.getItem(statusKey(phone)) || 'null');
      return status && /^[0-9]{3}$/.test(status.code) ? status : null;
    } catch { return null; }
  },
  async register(phone: string): Promise<ReferralStatus> {
    const running = registrations.get(phone);
    if (running) return running;
    const task = (async () => {
      const deviceId = await PremiumService.deviceIdentity();
      const referralCode = ReferralService.pendingCode(phone) || '';
      const status = await appRequest<ReferralStatus>('/referrals/register', { phone, deviceId, referralCode });
      localStorage.setItem(statusKey(phone), JSON.stringify(status));
      localStorage.removeItem(signupKey(phone));
      window.dispatchEvent(new Event(referralUpdated));
      return status;
    })();
    registrations.set(phone, task);
    try { return await task; } finally { registrations.delete(phone); }
  },
  async beforePurchase(phone: string) {
    if (!ReferralService.pendingCode(phone)) return;
    const config = await AdminService.config();
    if (config.referralsEnabled) await ReferralService.register(phone);
    else if (ReferralService.pendingCode(phone)) throw new Error('The server needs the referral update before this code can be applied.');
  }
};
