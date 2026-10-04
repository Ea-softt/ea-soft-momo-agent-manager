import { validateAccess, type PremiumAccess } from './premiumAccess.ts';
interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void; }
interface CachedAccess { access: PremiumAccess; trusted: number; wall: number; elapsed: number; session: string; }
export class OfflinePremium {
  storage: Storage; wall: () => number; elapsed: () => number; session: string;
  constructor(storage: Storage, wall: () => number, elapsed: () => number, session: string) {
    this.storage = storage; this.wall = wall; this.elapsed = elapsed; this.session = session;
  }
  private key(phone: string) { return `momo_premium_access_v1:${phone}`; }
  save(phone: string, access: PremiumAccess) {
    validateAccess(access, phone);
    this.storage.setItem(this.key(phone), JSON.stringify({ access, trusted: access.serverNow, wall: this.wall(), elapsed: this.elapsed(), session: this.session }));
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
    this.storage.setItem(this.key(phone), JSON.stringify({ access, trusted, wall, elapsed, session: this.session }));
    return access;
  }
}
