import test from 'node:test';
import assert from 'node:assert/strict';
import { OfflinePremium } from '../src/services/offlinePremium.ts';
import type { PremiumAccess } from '../src/services/premiumAccess.ts';

const DAY = 86_400_000;
const start = Date.UTC(2026, 9, 4);
const original: PremiumAccess = { phone: '0241234567', serverNow: start, expiresAt: start + 30 * DAY,
  trialEndsAt: start + 30 * DAY, active: true, plan: 'TRIAL', reminder: false, pricePesewas: 550, currency: 'GHS', periodDays: 30 };
function fixture() {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  let wall = start, elapsed = 1000;
  const create = (session = 'first') => new OfflinePremium(storage, () => wall, () => elapsed, session);
  return { create, values, advance: (days: number) => { wall += days * DAY; elapsed += days * DAY; },
    wall: (value: number) => { wall = value; }, elapsed: (value: number) => { elapsed = value; } };
}
test('offline expiry survives app restart and requires no network service', () => {
  const f = fixture(), db = f.create();
  db.save(original.phone, original); f.advance(10);
  f.elapsed(0);
  const restored = f.create('restarted').load(original.phone)!;
  assert.equal(restored.expiresAt, original.expiresAt);
  assert.equal(restored.expiresAt - restored.serverNow, 20 * DAY);
  assert.equal(restored.active, true);
  assert.equal(f.create().load('0247654321'), null);
});
test('five-day warnings start for both trial and paid access; expiry cannot renew itself', () => {
  for (const plan of ['TRIAL', 'PREMIUM'] as const) {
    const f = fixture(), db = f.create(); db.save(original.phone, { ...original, plan });
    f.advance(24); assert.equal(db.load(original.phone)!.reminder, false);
    f.advance(1); assert.equal(db.load(original.phone)!.reminder, true);
    f.advance(5); assert.equal(db.load(original.phone)!.active, false);
    f.advance(2); assert.equal(f.create('restart').load(original.phone)!.active, false);
    assert.equal(db.load(original.phone)!.expiresAt, original.expiresAt);
  }
});
test('changing wall time cannot extend same-session access or move trusted time backward', () => {
  const f = fixture(), db = f.create(); db.save(original.phone, original);
  f.advance(5); const before = db.load(original.phone)!;
  f.wall(start - 100 * DAY); f.elapsed(1000 + 6 * DAY);
  assert.equal(db.load(original.phone)!.serverNow, start + 6 * DAY);
  assert.ok(f.create('after-reboot').load(original.phone)!.serverNow >= before.serverNow);
});
test('verified renewal persists for offline use while another account cannot overwrite it', () => {
  const f = fixture(), db = f.create(); db.save(original.phone, original);
  const renewed = { ...original, plan: 'PREMIUM' as const, expiresAt: start + 60 * DAY };
  db.save(original.phone, renewed);
  assert.equal(f.create('restart').load(original.phone)!.expiresAt, start + 60 * DAY);
  assert.throws(() => db.save('0247654321', renewed), /verify Premium/);
});
test('missing or damaged storage does not invent a fresh trial', () => {
  const f = fixture(), db = f.create();
  assert.equal(db.load(original.phone), null);
  f.values.set(`momo_premium_access_v1:${original.phone}`, '{broken');
  assert.throws(() => db.load(original.phone));
});
