import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PaymentGateway, BillingError, verifyWebhook } from './gateway.mjs';
import { AdminRegistry } from './admin.mjs';

export function createBillingServer(config) {
  const publicUrl = new URL(config.publicUrl);
  // Keep a reverse-proxy prefix such as /premium in Paystack's return URL.
  if (!publicUrl.pathname.endsWith('/')) publicUrl.pathname += '/';
  if (!config.secret?.startsWith('sk_')) throw new Error('Set PAYSTACK_SECRET_KEY on the billing server.');
  if (publicUrl.protocol !== 'https:') throw new Error('PUBLIC_URL must use HTTPS.');
  const paystack = config.paystack || (async (path, data) => {
    const response = await fetch(`https://api.paystack.co${path}`, {
      method: data ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${config.secret}`, 'Content-Type': 'application/json' },
      ...(data ? { body: JSON.stringify(data) } : {})
    });
    const result = await response.json();
    if (!response.ok || !result.status) throw new BillingError('Payment service is unavailable. Try again shortly.', 502);
    return result.data;
  });
  const registry = config.admin ? new AdminRegistry({ ...config.admin, secret: config.secret, price: config.price, clock: config.clock }) : null;
  const gateway = new PaymentGateway({ secret: config.secret, price: registry?.state.pricePesewas ?? config.price, paystack, clock: config.clock });
  const origins = new Set(config.origins);
  const limits = new Map();
  let paymentWork = 0;
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(data));
    };
    if (origin) {
      if (!origins.has(origin)) { send(403, { error: 'Origin not allowed.' }); return; }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const path = new URL(req.url, publicUrl).pathname;
    try {
      const now = Date.now(), ip = req.socket.remoteAddress || 'unknown';
      // In-memory request limits contain only IP counts, never payment/user records.
      if (limits.size > 10_000) for (const [key, value] of limits) if (value.until <= now) limits.delete(key);
      const authWork = path.startsWith('/auth/') || path === '/admin/login' || path === '/purchase/start' ||
        path === '/purchase/manual/start' || path === '/purchase/manual/submit' || path === '/recovery/start' || path === '/recovery/complete';
      const key = `${ip}:${authWork ? 'auth' : 'api'}`;
      const limit = limits.get(key);
      const bucket = limit && limit.until > now ? limit : { count: 0, until: now + 60_000 };
      limits.set(key, bucket);
      if (++bucket.count > (authWork ? 10 : 150)) throw new BillingError('Too many requests. Try again in a minute.', 429);
      let raw = Buffer.alloc(0);
      for await (const chunk of req) {
        raw = Buffer.concat([raw, chunk]);
        if (raw.length > 64 * 1024) throw new BillingError('Request is too large.', 413);
      }
      if (path === '/paystack/webhook' && req.method === 'POST') {
        if (!verifyWebhook(raw, req.headers['x-paystack-signature'], config.secret)) throw new BillingError('Invalid signature.', 401);
        // Acknowledge signed notifications without saving or granting any access.
        send(200, { received: true }); return;
      }
      if (path === '/payment/return' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
        res.end('<!doctype html><html><meta name="viewport" content="width=device-width"><title>MoMo Agent Manager Premium</title><body style="font-family:sans-serif;padding:32px"><h1>Return to MoMo Agent Manager</h1><p>Your payment will be checked securely in the app. You can close this browser.</p></body></html>'); return;
      }
      const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BillingError('Invalid request.');
      if (path === '/health' && req.method === 'GET') {
        send(200, { service: 'mom-manager', status: 'ok', paymentProtocol: 'stateless-v1', paymentVerification: 'hosted-page-v2' }); return;
      }
      if (path === '/app/config' && req.method === 'GET') {
        send(200, { pricePesewas: registry?.state.pricePesewas ?? gateway.price, reportingEnabled: !!registry, adminEnabled: !!registry, referralsEnabled: !!registry }); return;
      }
      if (path === '/app/heartbeat' && req.method === 'POST') {
        if (!registry) throw new BillingError('User reporting is not configured.', 503);
        send(200, await registry.heartbeat(body)); return;
      }
      if (path.startsWith('/referrals/') && req.method === 'POST') {
        if (!registry) throw new BillingError('Referrals are not configured on the server.', 503);
        if (path === '/referrals/register') { send(200, await registry.registerReferral(body)); return; }
        if (path === '/referrals/rewards') { send(200, registry.referralRewards(body)); return; }
        throw new BillingError('Not found.', 404);
      }
      if (path === '/admin/login' && req.method === 'POST') {
        if (!registry) throw new BillingError('Admin sign-in is not configured on the server.', 503);
        send(200, await registry.login(body)); return;
      }
      if (path.startsWith('/admin/')) {
        if (!registry) throw new BillingError('Admin is not configured on the server.', 503);
        registry.authorize(req.headers.authorization);
        if (path === '/admin/dashboard' && req.method === 'GET') { send(200, registry.dashboard()); return; }
        if (path === '/admin/notifications' && req.method === 'POST') { send(200, registry.notifications(body)); return; }
        if (path === '/admin/price' && req.method === 'POST') { send(200, await registry.setPrice(body)); return; }
        if (path === '/admin/users/update' && req.method === 'POST') { send(200, await registry.updateUser(body)); return; }
        if (path === '/admin/users/delete' && req.method === 'POST') { send(200, await registry.deleteUser(body)); return; }
        if (path === '/admin/manual-payments/review' && req.method === 'POST') { send(200, await registry.reviewManualPayment(body)); return; }
        throw new BillingError('Not found.', 404);
      }
      const callback = new URL('payment/return', publicUrl).href;
      const operations = {
        '/purchase/start': () => gateway.startPurchase(body, callback),
        '/purchase/manual/start': () => {
          if (!registry) throw new BillingError('Manual Premium payment review is not configured.', 503);
          return registry.startManualPayment(body);
        },
        '/purchase/manual/submit': () => {
          if (!registry) throw new BillingError('Manual Premium payment review is not configured.', 503);
          return registry.submitManualPayment(body);
        },
        '/purchase/manual/status': () => {
          if (!registry) throw new BillingError('Manual Premium payment review is not configured.', 503);
          return registry.manualPaymentStatus(body);
        },
        '/purchase/verify': () => gateway.verifyPurchase(body),
        '/recovery/start': () => gateway.startRecovery(body, callback),
        '/recovery/verify': () => gateway.verifyRecovery(body),
        '/recovery/complete': () => gateway.completeRecovery(body)
      };
      if (req.method === 'POST' && Object.hasOwn(operations, path)) {
        if (paymentWork >= 4) throw new BillingError('Payment service is busy. Try again shortly.', 503);
        paymentWork++;
        try {
          gateway.price = registry?.state.pricePesewas ?? gateway.price;
          const result = await operations[path]();
          if (registry && result.paid && result.access) await registry.recordPayment(body, result.access);
          send(200, result);
        } finally { paymentWork--; }
        return;
      }
      if (path.startsWith('/auth/') || path.startsWith('/payments/') || path === '/device/bind' || path === '/access')
        throw new BillingError('Update the Android app. This server only opens and verifies Paystack payments.', 410);
      throw new BillingError('Not found.', 404);
    } catch (error) {
      const status = error instanceof SyntaxError ? 400 : error.status || 500;
      send(status, { error: status === 500 ? 'Could not complete this request. Try again.' : error.message });
    }
  });
  server.requestTimeout = 30_000; server.headersTimeout = 15_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = createBillingServer({
    publicUrl: process.env.PUBLIC_URL, secret: process.env.PAYSTACK_SECRET_KEY,
    price: Number(process.env.MONTHLY_PRICE_PESEWAS || 550),
    ...(process.env.ADMIN_PASSWORD_HASH ? { admin: { phone: process.env.ADMIN_PHONE, passwordHash: process.env.ADMIN_PASSWORD_HASH, file: resolve(process.env.ADMIN_DATA_PATH || './data/admin.json') } } : {}),
    origins: (process.env.ALLOWED_ORIGINS || 'https://localhost').split(',').map(value => value.trim())
  });
  server.listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1', () => console.log('Premium billing server is listening.'));
}
