import assert from 'node:assert/strict';
import test from 'node:test';
import { isPremiumRecipientPaymentSms, parseMomoSms, parseMtnMomoSms } from '../src/services/smsParsers.ts';

test('MobileMoney sender extracts all fields from cash received SMS including masked numbers', () => {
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

test('MobileMoney sender extracts agent cash-in and cash-out formats', () => {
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

test('wallet balance parsing keeps all digits in ungrouped thousands values', () => {
  const sms = 'You have received GHS 1.00 from 0241234567. Transaction ID: M123456789. New wallet balance: GHS 3303.36.';
  const parsed = parseMtnMomoSms('MobileMoney', sms);
  assert.ok(parsed);
  assert.equal(parsed.walletBalancePesewas, 330336);
});

test('parseMomoSms only records SMS from MobileMoney sender and ignores other senders', () => {
  const sms = 'You have received GHS 300.00 from 0209876543 - Kojo Antwi on 26/11/2026 at 4:33 PM. Transaction ID: TC99887766. New balance: GHS 1,450.00.';
  assert.equal(parseMomoSms('TelecelCash', sms), null);
  assert.equal(parseMomoSms('ATMoney', sms), null);
  assert.equal(parseMomoSms('0241234567', sms), null);
  assert.ok(parseMomoSms('mobilemoney', sms));
});

test('SMS parsers ignore OTPs, failed transactions, and non-MoMo messages', () => {
  assert.equal(parseMomoSms('MobileMoney', 'Your one-time password (OTP) is 482910. Do not share with anyone.'), null);
  assert.equal(parseMomoSms('MobileMoney', 'Transaction failed: Insufficient funds for GHS 500.00. Transaction ID: M123456789.'), null);
  assert.equal(parseMomoSms('MobileMoney', 'Enjoy 50% bonus data when you recharge via MoMo today!'), null);
});

test('Premium payment SMS is identified separately from agent cashbook transactions', () => {
  const body = 'You have successfully sent GHS 5.50 to EMMANUEL ACKAH (0541021978). Transaction ID: 12345678901.';
  assert.equal(isPremiumRecipientPaymentSms('MobileMoney', body), true);
  assert.equal(isPremiumRecipientPaymentSms('OtherSender', body), false);
  assert.equal(isPremiumRecipientPaymentSms('MobileMoney', 'You have received GHS 5.50 from EMMANUEL ACKAH.'), false);
});
