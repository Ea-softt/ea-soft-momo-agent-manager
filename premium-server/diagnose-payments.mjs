// Read-only diagnostics: never create payments or log keys, customers, or receipt contents.
import { PaymentGateway } from './gateway.mjs';
const key = process.env.PAYSTACK_SECRET_KEY;
if (!/^sk_(test|live)_/.test(key || '')) {
  console.error('Configure PAYSTACK_SECRET_KEY privately on the server.');
  process.exitCode = 1;
} else {
  try {
    const response = await fetch('https://api.paystack.co/transaction?perPage=20&page=1', {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000)
    });
    const result = await response.json();
    if (!response.ok || !result.status || !Array.isArray(result.data)) {
      console.error(`Paystack lookup failed (HTTP ${response.status}).`);
      process.exitCode = 1;
    } else {
      const transactions = await Promise.all(result.data.slice(0, 10).map(async payment => {
        let metadata = payment.metadata;
        if (typeof metadata === 'string') {
          try { metadata = JSON.parse(metadata); } catch { metadata = null; }
        }
        let pageShape;
        if (typeof metadata?.referrer === 'string') {
          try {
            const referrer = new URL(metadata.referrer);
            const match = /^\/pay\/(mam-[a-f0-9]{36})\/?$/.exec(referrer.pathname);
            pageShape = { scheme: referrer.protocol, host: referrer.hostname, appSlug: !!match };
            if (referrer.protocol === 'https:' && ['paystack.com', 'paystack.shop'].includes(referrer.hostname) && match) {
              const pageResponse = await fetch(`https://api.paystack.co/page/${match[1]}`, {
                headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000)
              });
              const page = await pageResponse.json();
              pageShape = { ...pageShape, found: page.status === true,
                metadataFields: Object.keys(page.data?.metadata || {}),
                checkoutMetadataPresent: ['order_reference', 'installation_hash', 'phone_hash', 'purpose']
                  .every(field => typeof page.data?.metadata?.[field] === 'string') };
              if (pageShape.checkoutMetadataPresent) {
                const gateway = new PaymentGateway({ secret: key, paystack: async path => {
                  const response = await fetch(`https://api.paystack.co${path}`, {
                    headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000)
                  });
                  const result = await response.json();
                  if (!response.ok || !result.status) throw new Error('Read-only lookup failed');
                  return result.data;
                } });
                const verified = await gateway.payment({ mode: 'page', reference: page.data.metadata.order_reference,
                  createdAt: Date.parse(page.data.createdAt) });
                pageShape.gatewayLocatedAndVerified = verified?.reference === payment.reference && verified.status === 'success' &&
                  verified.amount === page.data.amount && verified.currency === page.data.currency;
              }
            }
          } catch { pageShape = { lookupFailed: true }; }
        }
        return { status: payment.status, amount: payment.amount, currency: payment.currency,
          metadataType: typeof payment.metadata,
          metadataFields: metadata && typeof metadata === 'object' ? Object.keys(metadata) : [],
          checkoutMetadataPresent: ['order_reference', 'installation_hash', 'phone_hash', 'purpose']
            .every(field => typeof metadata?.[field] === 'string'),
          paidAt: payment.paid_at, pageShape };
      }));
      console.log(JSON.stringify({ mode: key.startsWith('sk_live_') ? 'live' : 'test', transactions }, null, 2));
    }
  } catch {
    console.error('Could not reach Paystack. No payment was created or changed.');
    process.exitCode = 2;
  }
}
