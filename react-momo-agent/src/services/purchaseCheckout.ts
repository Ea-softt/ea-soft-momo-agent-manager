import { networkRequest } from './networkRequest.ts';
import { isPurchaseSession } from './paymentCapability.ts';

export interface PurchaseCheckout { url: string; purchaseToken: string }

/** Request checkout directly; /health and server version metadata never gate payment. */
export async function createPurchaseCheckout(server: string, phone: string, deviceId: string,
  fetcher: typeof fetch = networkRequest): Promise<PurchaseCheckout> {
  if (!server || new URL(server).protocol !== 'https:') throw new Error('Premium requires a secure billing server.');
  const response = await fetcher(server.replace(/\/$/, '') + '/purchase/start', {
    method: 'POST', signal: AbortSignal.timeout(20_000), cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, deviceId })
  });
  const checkout = await response.json();
  if (!response.ok) throw new Error(checkout?.error || 'Could not open Paystack. Please try again.');
  if (!isPurchaseSession(checkout?.purchaseToken) || typeof checkout?.url !== 'string')
    throw new Error('Could not start payment. Please try again.');
  let url: URL;
  try { url = new URL(checkout.url); } catch { throw new Error('Invalid payment address.'); }
  if (url.protocol !== 'https:' || !(url.hostname === 'checkout.paystack.com' ||
      (url.hostname === 'paystack.com' && url.pathname.startsWith('/pay/')))) throw new Error('Invalid payment address.');
  return { url: url.href, purchaseToken: checkout.purchaseToken };
}
