import test from 'node:test';
import assert from 'node:assert/strict';
import { premiumRemaining, validateAccess, type PremiumAccess } from '../src/services/premiumAccess.ts';

const access: PremiumAccess = { phone: '0241234567', serverNow: 1_800_000_000_000, expiresAt: 1_800_086_400_000,
  trialEndsAt: 1_800_086_400_000, active: true, plan: 'TRIAL', reminder: true, pricePesewas: 550, currency: 'GHS', periodDays: 30 };
test('expiry uses elapsed time against server time, not the editable phone date', () => {
  assert.equal(premiumRemaining(access, 1000, 1000), 86_400_000);
  assert.equal(premiumRemaining(access, 1000, 86_401_000), 0);
  assert.equal(premiumRemaining(access, 1000, 100_000_000), 0);
});
test('a response cannot grant access to another phone or with inconsistent expiry', () => {
  assert.equal(validateAccess(access, access.phone), access);
  assert.throws(() => validateAccess(access, '0247654321'), /verify Premium/);
  assert.throws(() => validateAccess({ ...access, expiresAt: access.serverNow }, access.phone), /verify Premium/);
  assert.throws(() => validateAccess({ ...access, pricePesewas: 0 }, access.phone), /verify Premium/);
  assert.throws(() => validateAccess({ ...access, periodDays: 1 }, access.phone), /verify Premium/);
});
