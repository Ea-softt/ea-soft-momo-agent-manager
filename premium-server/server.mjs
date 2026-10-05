import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BillingStore, BillingError, verifyWebhook } from './billing.mjs';

export function createBillingServer(config) {
  const publicUrl = new URL(config.publicUrl);
  // Keep a reverse-proxy prefix such as /premium in Paystack's return URL.
  if (!publicUrl.pathname.endsWith('/')) publicUrl.pathname += '/';
  if (!config.secret?.startsWith('sk_')) throw new Error('Set PAYSTACK_SECRET_KEY on the billing server.');
  if (publicUrl.protocol !== 'https:') throw new Error('PUBLIC_URL must use HTTPS.');
  const dbPath = resolve(config.databasePath);
  mkdirSync(dirname(dbPath), { recursive: true });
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
  const store = new BillingStore(dbPath, { price: config.price, paystack });
  const origins = new Set(config.origins);
  const limits = new Map();
  let passwordWork = 0;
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
      // Limit all requests and expensive password work; never log bodies, tokens or passwords.
      if (limits.size > 10_000) for (const [key, value] of limits) if (value.until <= now) limits.delete(key);
      const authWork = path.startsWith('/auth/') || path === '/purchase/start' || path === '/recovery/start' || path === '/recovery/complete';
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
        const event = JSON.parse(raw.toString('utf8'));
        if (event.event === 'charge.success') {
          // Also retrieve authoritative transaction data. The browser cannot grant access.
          try { await store.verify(event.data.reference); }
          catch (error) { if (error.status !== 404) throw error; }
        }
        send(200, { received: true }); return;
      }
      if (path === '/payment/return' && req.method === 'GET') {
        const reference = new URL(req.url, publicUrl).searchParams.get('reference');
        if (reference) {
          try { await store.verify(reference); }
          catch (error) { if (![404, 422].includes(error.status)) throw error; }
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
        res.end('<!doctype html><html><meta name="viewport" content="width=device-width"><title>MoMo Agent Manager Premium</title><body style="font-family:sans-serif;padding:32px"><h1>Return to MoMo Agent Manager</h1><p>Your payment will be checked securely in the app. You can close this browser.</p></body></html>'); return;
      }
      const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
      if (path === '/health' && req.method === 'GET') {
        send(200, { service: 'mom-manager', status: 'ok' }); return;
      }
      if (path === '/purchase/start' && req.method === 'POST') {
        if (passwordWork >= 4) throw new BillingError('Payment service is busy. Try again shortly.', 503);
        passwordWork++;
        try { send(200, await store.startPurchase(body, new URL('payment/return', publicUrl).href)); }
        finally { passwordWork--; }
        return;
      }
      if (path === '/purchase/verify' && req.method === 'POST') {
        send(200, await store.verifyPurchase(body)); return;
      }
      if (path.startsWith('/recovery/') && req.method === 'POST') {
        if (path === '/recovery/start') {
          // Older installations can enroll with their private saved session even
          // when the local password is forgotten. Never expose that session to the locked UI.
          const savedToken = (req.headers.authorization || '').replace(/^Bearer /, '');
          if (savedToken) {
            let accountId;
            try { accountId = store.authenticate(savedToken); } catch (error) { if (error.status !== 401) throw error; }
            if (accountId) {
              if (store.account(accountId).phone !== body.phone) throw new BillingError('Recovery must use your saved account number.', 403);
              store.bindDevice(accountId, body.deviceId);
            }
          }
          send(200, await store.startRecovery(body, new URL('payment/return', publicUrl).href));
        }
        else if (path === '/recovery/verify') send(200, await store.verifyRecovery(body));
        else if (path === '/recovery/complete') {
          if (passwordWork >= 4) throw new BillingError('Recovery is busy. Try again shortly.', 503);
          passwordWork++;
          try { send(200, await store.completeRecovery(body)); } finally { passwordWork--; }
        } else throw new BillingError('Not found.', 404);
        return;
      }
      if ((path === '/auth/register' || path === '/auth/login') && req.method === 'POST') {
        if (passwordWork >= 4) throw new BillingError('Sign-in is busy. Try again shortly.', 503);
        passwordWork++;
        try { send(200, await (path.endsWith('register') ? store.register(body) : store.login(body))); }
        finally { passwordWork--; }
        return;
      }
      const id = store.authenticate((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (path === '/access' && req.method === 'GET') send(200, store.access(id));
      else if (path === '/device/bind' && req.method === 'POST') send(200, store.bindDevice(id, body.deviceId));
      else if (path === '/payments/initialize' && req.method === 'POST') send(200, await store.checkout(id, new URL('payment/return', publicUrl).href, body.email, false, body.direct === true));
      else if (path === '/payments/verify' && req.method === 'POST') send(200, body.reference ? await store.verify(body.reference, id) : await store.verifyPending(id));
      else throw new BillingError('Not found.', 404);
    } catch (error) {
      const status = error instanceof SyntaxError ? 400 : error.status || 500;
      send(status, { error: status === 500 ? 'Could not complete this request. Try again.' : error.message });
    }
  });
  server.requestTimeout = 30_000; server.headersTimeout = 15_000;
  server.on('close', () => store.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = createBillingServer({
    publicUrl: process.env.PUBLIC_URL, secret: process.env.PAYSTACK_SECRET_KEY,
    databasePath: process.env.DATABASE_PATH || './data/premium.sqlite',
    price: Number(process.env.MONTHLY_PRICE_PESEWAS || 550),
    origins: (process.env.ALLOWED_ORIGINS || 'https://localhost').split(',').map(value => value.trim())
  });
  server.listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1', () => console.log('Premium billing server is listening.'));
}
