import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProfiles, isPhoneConfirmation, parseMenu, transactionFields, upgradeMtnProfile, validateProfile } from '../src/services/ussdProfiles.ts';
import { detectProvider } from '../src/utils/helpers.ts';

const valid = emptyProfiles().MTN.CASH_IN;
const reference = 'EA-20261001-000001';

test('full profiles require exactly one customer and amount step', () => {
  assert.deepEqual(validateProfile(valid).map(step => step.reply), ['3', '1', '{{phone}}', '{{phoneConfirm}}', '{{amount}}', '{{reference}}']);
  assert.deepEqual(validateProfile(emptyProfiles().MTN.CASH_OUT).map(step => step.reply), ['2', '1', '{{phone}}', '{{phoneConfirm}}', '{{amount}}', '{{reference}}']);
  assert.throws(() => validateProfile({ ...valid, menu: valid.menu + '\nRepeat phone => {{phone}}' }));
  assert.throws(() => validateProfile({ ...valid, code: '*171*3*1234#' }));
});

test('PIN, authorization and static personal data cannot be menu replies', () => {
  for (const menu of ['Enter PIN => 1', 'Confirm amount => 1', 'Enter password => 1', 'Enter amount => 1234', 'Enter number => 0241234567']) assert.throws(() => parseMenu(menu));
  assert.throws(() => parseMenu(''));
  assert.throws(() => parseMenu('Cash In 3'));
  assert.throws(() => parseMenu(Array(13).fill('Next menu => 1').join('\n')));
});

test('transaction fields preserve pesewas and reject invalid or unsafe amounts', () => {
  assert.deepEqual(transactionFields('+233 24 123 4567', 10001, reference), { phone: '0241234567', amount: '100.01', reference: '4567' });
  assert.equal(transactionFields('0241230007', 100, reference).reference, '0007');
  assert.equal(transactionFields('0241234567', 1, reference).amount, '0.01');
  for (const amount of [0, -1, 1.5, NaN, Infinity, 100_000_000_000]) assert.throws(() => transactionFields('0241234567', amount, reference));
  assert.throws(() => transactionFields('1234', 100, reference));
  assert.throws(() => transactionFields('0241234567', 100, '1234'));
});

test('unverified networks have no guessed shortcodes', () => {
  const profiles = emptyProfiles();
  assert.equal(profiles.MTN.CASH_IN.code, '*171#');
  assert.ok(profiles.MTN.CASH_OUT.menu.startsWith('Cash Out => 2'));
  assert.equal(profiles.Telecel.CASH_IN.code, '');
  assert.equal(profiles.AT.CASH_OUT.code, '');
  profiles.MTN.CASH_IN.code = '*999#';
  assert.equal(profiles.MTN.CASH_OUT.code, '*171#');
});

test('MTN requires the exact step order and stops at reference', () => {
  assert.throws(() => validateProfile(valid, 'CASH_OUT'));
  assert.throws(() => validateProfile({ ...valid, menu: valid.menu.replace('\nReference => {{reference}}', '') }));
  assert.throws(() => validateProfile({ ...valid, menu: valid.menu + '\nProceed now => 1' }));
  assert.throws(() => validateProfile({ ...valid, menu: valid.menu.replace('Mobile Money User => 1', 'Mobile Money User => 2') }));
  assert.throws(() => validateProfile({ ...valid, menu: valid.menu.replace('{{phoneConfirm}}', '{{amount}}') }));
});

test('existing MTN settings gain the missing steps without losing custom labels', () => {
  const old = { code: '*171#', menu: 'Pay Cash Out => 2\nCustomer mobile number => {{phone}}\nWithdrawal amount => {{amount}}\nReference number => {{reference}}' };
  const updated = upgradeMtnProfile(old, 'CASH_OUT');
  assert.equal(validateProfile(updated, 'CASH_OUT').length, 6);
  assert.ok(updated.menu.includes('Customer mobile number => {{phone}}'));
  assert.deepEqual(upgradeMtnProfile(updated, 'CASH_OUT'), updated);
  assert.deepEqual(upgradeMtnProfile({ code: '*171#', menu: 'Cash In => 3' }, 'CASH_IN'), valid);
});

test('only the customer-number check can bypass confirmation protection', () => {
  assert.equal(parseMenu('Confirm mobile number => {{phoneConfirm}}').length, 1);
  assert.equal(isPhoneConfirmation('Re-enter customer number'), true);
  for (const prompt of ['Confirm amount', 'Confirm transaction for mobile number', 'Enter PIN to confirm mobile number']) {
    assert.equal(isPhoneConfirmation(prompt), false);
    assert.throws(() => parseMenu(`${prompt} => {{phoneConfirm}}`));
  }
  assert.throws(() => parseMenu('Confirm mobile number => {{phone}}'));
});

test('MTN prefix detection handles local and international customer numbers', () => {
  for (const phone of ['0241234567', '+233 24 123 4567', '233241234567', '(054) 123-4567']) assert.equal(detectProvider(phone), 'MTN');
  assert.equal(detectProvider('0201234567'), 'Telecel');
  assert.equal(detectProvider('1234'), 'Other');
});
