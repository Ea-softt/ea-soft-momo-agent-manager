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

test('parseMomoSms accepts official MoMo senders and ignores personal numbers or unrelated senders', () => {
  const mtnSms = 'Cash-out made for GHS 500.00 from 024XXXXXXX KWAME MENSAH on 26/11/2026 at 4:33 PM. Financial Transaction ID: M123456789. New wallet balance: GH₵2,500.00.';
  assert.equal(parseMomoSms('0241234567', mtnSms), null);
  assert.equal(parseMomoSms('+233241234567', mtnSms), null);
  assert.equal(parseMomoSms('Friend', mtnSms), null);
  assert.ok(parseMomoSms('mobilemoney', mtnSms));
  assert.ok(parseMomoSms('Mobile Money', mtnSms));
  assert.ok(parseMomoSms('MTN MoMo', mtnSms));

  const telecelSms = '000012345678 Confirmed. Cash-out made for GHS 300.00 from 0209876543 - Kojo Antwi on 26/11/2026 at 4:33 PM. Your new Telecel Cash balance is GHS 1,450.00.';
  assert.ok(parseMomoSms('TelecelCash', telecelSms));
  assert.ok(parseMomoSms('Telecel', telecelSms));

  const atSms = 'TxId: AT123456789. Cash-in made for GHS 75.00 to 0271234567 Yaw Mensah on 26/11/2026 at 09:15 AM. Your new wallet balance is GHS 525.00.';
  assert.ok(parseMomoSms('ATMoney', atSms));
  assert.ok(parseMomoSms('AT', atSms));
});

test('parseMomoSms ignores normal wallet notifications and only saves agent-service lines', () => {
  const normalReceived = 'You have received GHS 300.00 from 0209876543 - Kojo Antwi on 26/11/2026 at 4:33 PM. Transaction ID: TC99887766. New balance: GHS 1,450.00.';
  const normalSent = 'You have successfully sent GHS 50.00 to 0241234567. Transaction ID: M123456789. New wallet balance: GHS 950.00.';
  assert.equal(parseMomoSms('MobileMoney', normalReceived), null);
  assert.equal(parseMomoSms('MTN MoMo', normalSent), null);
});

test('SMS parsers handle Cash In and Cash Out with "of" and "made for" variations', () => {
  const cashInOf = 'Cash In of GHS 50.00 to 0241234567 AMA BOATENG successful. Transaction ID: 123456789. Current Balance: GHS 1,000.00.';
  const parsedIn = parseMomoSms('Mobile Money', cashInOf);
  assert.ok(parsedIn);
  assert.equal(parsedIn.transactionType, 'CASH_IN');
  assert.equal(parsedIn.amountPesewas, 5000);

  const cashOutOf = 'Cash Out of GHS 80.00 from 0241234567 KWAME MENSAH successful. Transaction ID: 987654321. Current Balance: GHS 1,080.00.';
  const parsedOut = parseMomoSms('MTN', cashOutOf);
  assert.ok(parsedOut);
  assert.equal(parsedOut.transactionType, 'CASH_OUT');
  assert.equal(parsedOut.amountPesewas, 8000);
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
