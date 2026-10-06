import { validateAccess, type PremiumAccess } from './premiumAccess.ts';
interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void; }
interface CachedAccess { access: PremiumAccess; trusted: number; wall: number; elapsed: number; session: string; payments?: string[]; }
export class OfflinePremium {
  storage: Storage; wall: () => number; elapsed: () => number; session: string;
  constructor(storage: Storage, wall: () => number, elapsed: () => number, session: string) {
    this.storage = storage; this.wall = wall; this.elapsed = elapsed; this.session = session;
  }
  private key(phone: string) { return `momo_premium_access_v1:${phone}`; }
  save(phone: string, access: PremiumAccess) {
    validateAccess(access, phone);
    const previous = JSON.parse(this.storage.getItem(this.key(phone)) || 'null') as CachedAccess | null;
    this.storage.setItem(this.key(phone), JSON.stringify({ access, trusted: access.serverNow, wall: this.wall(), elapsed: this.elapsed(), session: this.session, payments: previous?.payments || [] }));
  }
  applyPayment(phone: string, receipt: PremiumAccess): PremiumAccess {
    validateAccess(receipt, phone);
    if (receipt.plan !== 'PREMIUM' || !/^MAM-[a-f0-9]{36}$/.test(receipt.paymentReference || '')) throw new Error('A new verified payment is required.');
    const current = this.load(phone);
    const saved = JSON.parse(this.storage.getItem(this.key(phone)) || 'null') as CachedAccess | null;
    const payments = saved?.payments || [];
    if (payments.includes(receipt.paymentReference!)) return current!;
    const month = 30 * 86_400_000;
    const paidAt = receipt.expiresAt - month;
    const serverNow = Math.max(receipt.serverNow, current?.serverNow || 0);
    const expiresAt = Math.max(current?.expiresAt || 0, paidAt) + month;
    const access = { ...receipt, serverNow, expiresAt, active: expiresAt > serverNow,
      reminder: expiresAt > serverNow && expiresAt - serverNow <= 5 * 86_400_000 };
    this.storage.setItem(this.key(phone), JSON.stringify({ access, trusted: serverNow, wall: this.wall(), elapsed: this.elapsed(), session: this.session,
      payments: [...payments, receipt.paymentReference] }));
    return access;
  }
  load(phone: string): PremiumAccess | null {
    const raw = this.storage.getItem(this.key(phone));
    if (!raw) return null;
    const saved: CachedAccess = JSON.parse(raw);
    validateAccess(saved.access, phone);
    if (![saved.trusted, saved.wall, saved.elapsed].every(Number.isFinite)) throw new Error('Offline Premium record is damaged. Restore access online.');
    const wall = this.wall(), elapsed = this.elapsed();
    const delta = this.session === saved.session && elapsed >= saved.elapsed
      ? elapsed - saved.elapsed : Math.max(0, wall - saved.wall, elapsed);
    const trusted = Math.floor(saved.trusted + delta);
    const remaining = saved.access.expiresAt - trusted;
    const access = { ...saved.access, serverNow: trusted, active: remaining > 0, reminder: remaining > 0 && remaining <= 5 * 86_400_000 };
    this.storage.setItem(this.key(phone), JSON.stringify({ access, trusted, wall, elapsed, session: this.session, payments: saved.payments || [] }));
    return access;
  }
}
