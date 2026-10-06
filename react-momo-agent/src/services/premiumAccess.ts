export interface PremiumAccess {
  phone: string;
  serverNow: number;
  expiresAt: number;
  trialEndsAt: number;
  active: boolean;
  plan: 'TRIAL' | 'PREMIUM';
  reminder: boolean;
  pricePesewas: number;
  currency: 'GHS';
  periodDays: number;
  /** A single verified receipt, never an account-wide server balance. */
  paymentReference?: string;
}
export function premiumRemaining(access: PremiumAccess, checkedAt: number, monotonicNow: number): number {
  return Math.max(0, access.expiresAt - access.serverNow - Math.max(0, monotonicNow - checkedAt));
}
export function validateAccess(value: PremiumAccess, phone: string): PremiumAccess {
  if (!value || value.phone !== phone || !Number.isSafeInteger(value.serverNow) || !Number.isSafeInteger(value.expiresAt) ||
      !Number.isSafeInteger(value.trialEndsAt) || !Number.isSafeInteger(value.pricePesewas) || value.pricePesewas <= 0 ||
      value.currency !== 'GHS' || value.periodDays !== 30 || !['TRIAL', 'PREMIUM'].includes(value.plan) ||
      value.active !== (value.expiresAt > value.serverNow)) throw new Error('Could not verify Premium access for this agent.');
  return value;
}
export function hasPaidAccess(access: PremiumAccess | null, remaining: number): boolean {
  return access?.plan === 'PREMIUM' && access.active && remaining > 0;
}
export function isNewPaidPeriod(access: PremiumAccess, previousExpiry: number): boolean {
  return access.active && access.plan === 'PREMIUM' && access.expiresAt > previousExpiry;
}
