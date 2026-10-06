import test from 'node:test';
import assert from 'node:assert/strict';
import { createPurchaseCheckout } from '../src/services/purchaseCheckout.ts';
import { isPurchaseSession, isPaymentCapability } from '../src/services/paymentCapability.ts';
import { PaymentGateway } from '../../premium-server/gateway.mjs';

const server = 'https://billing.example.com/premium';
const phone = '0241234567', deviceId = 'a'.repeat(64);
test('payment requests checkout directly and accepts the live API opaque session without a health/version check', async () => {
  const calls: string[] = [];
  const checkout = { url: 'https://checkout.paystack.com/test-checkout', purchaseToken: 'a'.repeat(43) };
  const fetcher: typeof fetch = async (input, options) => {
    calls.push(String(input));
    assert.equal(options?.method, 'POST');
    assert.equal(options?.cache, 'no-store');
    assert.deepEqual(JSON.parse(String(options?.body)), { phone, deviceId });
    return Response.json(checkout);
  };
  assert.deepEqual(await createPurchaseCheckout(server + '/', phone, deviceId, fetcher), checkout);
  assert.deepEqual(calls, [server + '/purchase/start']);
  assert.equal(isPurchaseSession(checkout.purchaseToken), true);
  assert.equal(isPaymentCapability(checkout.purchaseToken), false);
});
test('signed stateless checkout tokens and hosted Paystack pages are accepted too', async () => {
  const gateway = new PaymentGateway({ secret: 'sk_test_only', paystack: async (_path: string, body: { slug: string }) => ({ slug: body.slug }) });
  const checkout = await gateway.startPurchase({ phone, deviceId }, server + '/payment/return');
  const result = await createPurchaseCheckout(server, phone, deviceId, async () => Response.json(checkout));
  assert.equal(result.url, checkout.url);
  assert.equal(result.purchaseToken, checkout.purchaseToken);
  assert.equal(isPaymentCapability(result.purchaseToken), true);
});
test('unsafe checkout addresses and malformed sessions cannot be opened', async () => {
  for (const url of ['http://checkout.paystack.com/test', 'https://paystack.com.evil.example/pay/test', 'https://paystack.com/other', 'bad']) {
    await assert.rejects(createPurchaseCheckout(server, phone, deviceId, async () => Response.json({ url, purchaseToken: 'a'.repeat(43) })), /Invalid payment address/);
  }
  for (const purchaseToken of ['', null, 'v1.bad.bad', 'a'.repeat(42)]) {
    await assert.rejects(createPurchaseCheckout(server, phone, deviceId, async () => Response.json({ url: 'https://checkout.paystack.com/test', purchaseToken })), /Could not start payment/);
  }
});
test('real checkout failures retain the server message instead of an update prompt', async () => {
  await assert.rejects(createPurchaseCheckout(server, phone, deviceId, async () => Response.json({ error: 'Payment service is busy. Try again shortly.' }, { status: 503 })), /Payment service is busy/);
});
