import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAtMoneySms, parseMomoSms, parseMtnMomoSms, parseTelecelCashSms } from '../src/services/smsParsers.ts';

test('MTN MoMo parser extracts all fields from cash received SMS including masked numbers', () => {
  const sms = 'You have received GH₵500.00 from Kwame Mensah (024XXXXXXX) on 26/11/2026 at 4:33 PM. Transaction ID: M123456789. New wallet balance: GH₵2,500.00.';
  const parsed = parseMtnMomoSms('MobileMoney', sms);
  assert.ok(parsed);
  assert.equal(parsed.provider, 'MTN');
  assert.equal(parsed.networkLabel, 'MTN MoMo');
  assert.equal(parsed.transactionType, 'CASH_OUT');
  assert.equal(parsed.smsTransactionLabel, 'Cash received');
  assert.equal(parsed.amountPesewas, 50000);
  assert.equal(parsed.customerName, 'Kwame Mensah');
  assert.equal(parsed.customerPhone, '024XXXXXXX');
  assert.equal(parsed.externalTransactionId, 'M123456789');
  assert.equal(parsed.smsDate, '26/11/2026');
  assert.equal(parsed.smsTime, '4:33 PM');
  assert.equal(parsed.walletBalancePesewas, 250000);
});

test('MTN MoMo parser extracts agent cash-in and cash-out formats', () => {
  const cashIn = 'Cash-in made for GHS 150.50 to 0241234567 AMA BOATENG. Fee: GHS 0.00. Financial Transaction ID: 98765432101. Current Balance: GHS 1,849.50.';
  const parsedIn = parseMomoSms('MobileMoney', cashIn, Date.UTC(2026, 10, 26, 10, 15));
  assert.ok(parsedIn);
  assert.equal(parsedIn.provider, 'MTN');
  assert.equal(parsedIn.transactionType, 'CASH_IN');
  assert.equal(parsedIn.smsTransactionLabel, 'Cash sent');
  assert.equal(parsedIn.amountPesewas, 15050);
  assert.equal(parsedIn.customerPhone, '0241234567');
  assert.equal(parsedIn.customerName, 'AMA BOATENG');
  assert.equal(parsedIn.externalTransactionId, '98765432101');
  assert.equal(parsedIn.walletBalancePesewas, 184950);
});

test('Telecel Cash parser extracts received and sent transactions', () => {
  const received = '000012345678 Confirmed. You have received GHS 300.00 from 0209876543 - Kojo Antwi on 26/11/2026 at 4:33 PM. Your new Telecel Cash balance is GHS 1,450.00.';
  const parsed = parseTelecelCashSms('TelecelCash', received);
  assert.ok(parsed);
  assert.equal(parsed.provider, 'Telecel');
  assert.equal(parsed.networkLabel, 'Telecel Cash');
  assert.equal(parsed.transactionType, 'CASH_OUT');
  assert.equal(parsed.smsTransactionLabel, 'Cash received');
  assert.equal(parsed.amountPesewas, 30000);
  assert.equal(parsed.customerPhone, '0209876543');
  assert.equal(parsed.customerName, 'Kojo Antwi');
  assert.equal(parsed.externalTransactionId, '000012345678');
  assert.equal(parsed.smsDate, '26/11/2026');
  assert.equal(parsed.smsTime, '4:33 PM');
  assert.equal(parsed.walletBalancePesewas, 145000);

  const sent = 'Trans ID: TC99887766. Cash In of GHS 120.00 to 0501122334 (Abena Serwaa) successful on 26/11/2026 14:05. New balance: GHS 880.00.';
  const parsedSent = parseMomoSms('Telecel', sent);
  assert.ok(parsedSent);
  assert.equal(parsedSent.provider, 'Telecel');
  assert.equal(parsedSent.transactionType, 'CASH_IN');
  assert.equal(parsedSent.amountPesewas, 12000);
  assert.equal(parsedSent.customerPhone, '0501122334');
  assert.equal(parsedSent.customerName, 'Abena Serwaa');
  assert.equal(parsedSent.externalTransactionId, 'TC99887766');
  assert.equal(parsedSent.smsTime, '2:05 PM');
  assert.equal(parsedSent.walletBalancePesewas, 88000);
});

test('AT Money parser extracts received and sent transactions', () => {
  const received = 'TxId: AT123456789. You have received GHS 75.00 from Yaw Mensah (0271234567) on 26/11/2026 at 09:15 AM. Your new wallet balance is GHS 525.00.';
  const parsed = parseAtMoneySms('ATMoney', received);
  assert.ok(parsed);
  assert.equal(parsed.provider, 'AT');
  assert.equal(parsed.networkLabel, 'AT Money');
  assert.equal(parsed.transactionType, 'CASH_OUT');
  assert.equal(parsed.amountPesewas, 7500);
  assert.equal(parsed.customerName, 'Yaw Mensah');
  assert.equal(parsed.customerPhone, '0271234567');
  assert.equal(parsed.externalTransactionId, 'AT123456789');
  assert.equal(parsed.smsDate, '26/11/2026');
  assert.equal(parsed.smsTime, '9:15 AM');
  assert.equal(parsed.walletBalancePesewas, 52500);
});

test('SMS parsers ignore OTPs, failed transactions, and non-MoMo messages', () => {
  assert.equal(parseMomoSms('MobileMoney', 'Your one-time password (OTP) is 482910. Do not share with anyone.'), null);
  assert.equal(parseMomoSms('MobileMoney', 'Transaction failed: Insufficient funds for GHS 500.00. Transaction ID: M123456789.'), null);
  assert.equal(parseMomoSms('TelecelCash', 'Enjoy 50% bonus data when you recharge via Telecel Cash today!'), null);
});
