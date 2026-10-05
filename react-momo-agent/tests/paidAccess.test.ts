import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPaidAccess, isNewPaidPeriod, type PremiumAccess } from '../src/services/premiumAccess.ts';

test('only verified unexpired paid access unlocks services; legacy trials stay deposit-only', () => {
  const access: PremiumAccess = { phone: '0241234567', serverNow: 1000, expiresAt: 2000,
    trialEndsAt: 2000, active: true, plan: 'TRIAL', reminder: false,
    pricePesewas: 550, currency: 'GHS', periodDays: 30 };
  assert.equal(hasPaidAccess(null, 1000), false);
  assert.equal(hasPaidAccess(access, 1000), false);
  const paid: PremiumAccess = { ...access, plan: 'PREMIUM' };
  assert.equal(hasPaidAccess(paid, 1000), true);
  assert.equal(hasPaidAccess(paid, 0), false);
  assert.equal(hasPaidAccess({ ...paid, active: false }, 1000), false);
});
test('a reinstall cannot unlock from old paid access; only a newly verified paid period qualifies', () => {
  const previous: PremiumAccess = { phone: '0241234567', serverNow: 1000, expiresAt: 2000,
    trialEndsAt: 1000, active: true, plan: 'PREMIUM', reminder: false,
    pricePesewas: 550, currency: 'GHS', periodDays: 30 };
  assert.equal(isNewPaidPeriod(previous, previous.expiresAt), false);
  assert.equal(isNewPaidPeriod({ ...previous, expiresAt: 1999 }, previous.expiresAt), false);
  assert.equal(isNewPaidPeriod({ ...previous, expiresAt: 3000, plan: 'TRIAL' }, previous.expiresAt), false);
  assert.equal(isNewPaidPeriod({ ...previous, expiresAt: 3000, active: false }, previous.expiresAt), false);
  assert.equal(isNewPaidPeriod({ ...previous, expiresAt: 3000 }, previous.expiresAt), true);
});
