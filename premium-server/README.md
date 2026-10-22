# Premium payment gateway

Premium initially costs **GH₵5.50 for 30 days**. The [admin area](ADMIN.md) lets **0541021978** sign in on the same app login screen, change the price, review MTN payment claims, and view user counts, Premium status and recent activity. The updated app requires admin-enabled server storage for manual claim review; read the setup and storage details before deployment.

The updated app starts an MTN cash-in claim. After completing the MTN transfer, the agent enters the transaction ID and sends it to the admin review queue. Premium activates for 30 days only after an admin independently confirms and approves the payment. Paystack remains in use for paid local-password recovery and for older pending purchase sessions. The server does not use a SQL database; with admin enabled, its private `admin.json` stores claim status and carrier transaction IDs alongside reporting data. It never stores the user's PIN or a full carrier receipt.

Premium days and applied payment references stay in protected Android storage, outside financial backups. New installations start at **0 days**. Reinstalling or clearing app data removes the local balance and installation identity. A new verified purchase or a new server-authorized referral reward can grant days on that installation. Restarting or updating the app keeps its unused days, and each paid checkout adds 30 days only once. The [referral program](ADMIN.md#referral-rewards) adds **3 days to both users** after a referred new user's first verified Premium payment.

## Setup

1. Use Node.js 22.13 or later. No additional npm dependencies or database configuration are required.
2. Copy `.env.example` to `.env`. Set `PAYSTACK_SECRET_KEY` on the server only, `PUBLIC_URL`, `MONTHLY_PRICE_PESEWAS=550`, and the approved `ALLOWED_ORIGINS`.
3. Run `npm start` behind an HTTPS reverse proxy, binding to loopback port 8787. Never package the Paystack secret in the app.
4. Set the Android app's `VITE_PREMIUM_API_URL` to the same secure gateway address and build/sync the updated app. The native allowlist currently requires `https://104.248.239.23/premium`.

## MTN Premium payment review

The updated Android app requests `/purchase/manual/start`, which snapshots the current configured price and the fixed company recipient `0541021978` into an installation-bound claim. It then starts MTN `*171#` with options 3 and 1, enters that recipient twice and the saved price, and stops before authorization. The user enters their PIN and confirms manually. Only a completed matching carrier receipt with a financial transaction ID can be submitted to `/purchase/manual/submit`; the pre-payment “will be … continue?” prompt is not treated as success.

Each carrier transaction ID can be submitted only once. Submission leaves the claim pending in the admin portal; the admin must reconcile the transaction ID against company merchant records and approve or reject it. Approval provides one 30-day grant through `/purchase/manual/status`; the Android app applies it once to the installation that created the claim. Claim tokens are random, installation-bound and stored on the server only as hashes. This flow requires the admin registry and updated backend and Android app; enabling it deliberately stores claim metadata and carrier transaction IDs in `admin.json`.

## Paystack compatibility and recovery

`/purchase/start` and `/purchase/verify` remain available for older app versions and already-pending Paystack purchases. Signed gateway checkout tokens and legacy opaque purchase tokens are both supported. Android verifies a legacy token through the allowlisted `/purchase/verify` API and applies one month locally, using a stable token-derived reference for duplicate protection; it never restores that server's account-wide balance. The optional `/health` protocol marker remains available for deployment checks.

`/purchase/start` creates a fixed-amount hosted Paystack page that collects email on Paystack. It returns a signed 24-hour checkout capability to the app, tied to the phone, installation hash, amount, currency, purpose, and a random reference. This capability lives on the phone; the server does not retain it. Its HMAC uses the server-only Paystack secret, so do not rotate that key while checkout sessions are pending.

`/purchase/verify` checks the signature, expiry, and installation, looks up the transaction in Paystack's paginated history, and independently verifies the actual transaction reference. Amount, currency, metadata, purpose, and payment time must match. The response contains only the verified one-month grant. Android independently calls this endpoint over verified HTTPS before applying the month and marking the checkout reference as used. Repeated confirmation cannot add days twice. Historical receipts cannot restore days after reinstalling.

Hosted-page transactions may contain only a `referrer` URL pointing to `paystack.shop` or `paystack.com`. The gateway matches the exact checkout slug, independently verifies the transaction, and fetches the page through Paystack's authenticated API to validate its checkout metadata, amount, and currency. It does not assume page metadata appears in the transaction response.

Page lookup examines up to 1,000 recent successful transactions per verification. If that search is exhausted, the gateway asks the user to retry rather than granting access. Live Paystack checkout must still be tested with the owner's configured account and keys.

`/payment/return` displays a return-to-app message and grants no access. `/paystack/webhook` may acknowledge correctly signed notifications but stores nothing and grants no access. The app verifies payment directly, so webhook delivery is not required to unlock Premium. Former account and subscription routes return HTTP 410, requiring the updated Android app.

## Paid local password recovery

`/recovery/start` initializes a Paystack payment at the current Premium price using the receipt email and a signed capability specific to recovery. `/recovery/verify` and `/recovery/complete` verify this payment and, when admin is enabled, update reporting. The gateway does not receive the agent's new password or manage the device's login account.

Android requires the configured local sign-in number, independently verifies the recovery payment through the allowlisted gateway, changes its private password hash, disables the old fingerprint credential, and adds one month locally. Financial records remain intact. A used recovery payment cannot choose a different password; retrying an interrupted completion requires the same password. Re-enable fingerprint in Settings afterward. Browser previews do not support paid local-password recovery.

## Upgrade and remove old server storage

Deploy the new server and Android app together. Upload `gateway.mjs`, `server.mjs`, `start.mjs`, `admin.mjs`, `admin.test.mjs`, `hash-admin-password.mjs`, `ADMIN.md`, `package.json`, `billing.test.mjs`, and `remove-legacy-storage.mjs` into `/var/www/mom-manager/`. Preserve your `.env`, admin registry and Paystack key.

Stop the old process before removing its obsolete SQLite database. The cleanup command uses the existing `DATABASE_PATH` from `.env`, or `./data/premium.sqlite` when unset. It deletes only that database and its SQLite journal files, including the old server accounts and receipts. It refuses directories, symbolic links, and paths without a SQLite file extension. Configure the old database's exact path before running cleanup if you previously used another location.

```bash
cd /var/www/mom-manager
pm2 stop mom-manager
npm run remove:legacy-storage
npm test
pm2 restart mom-manager --update-env
```

Remove any other legacy billing database copies or backups from this server. Existing Paystack transactions remain in Paystack; new manual MTN claim and review metadata is stored in the private admin registry described in [ADMIN.md](ADMIN.md). Preserve that registry during upgrades. Old `billing.mjs` is obsolete and is no longer imported. `DATABASE_PATH` can be removed from `.env` after cleanup. Do not restart or change `ea-soft-api`.

Run `npm run check:paystack` for a read-only key check. Tests simulate Paystack checkout, pending/failed payment, mismatched amounts and metadata, signed capability tampering, restart, reinstall, pagination, local one-use recovery policy, and absence of server database writes. Test real checkout on Android before publishing the updated app.

## Deployment of mom-manager on 104.248.239.23

The intended public billing address is `https://104.248.239.23/premium`. Set `PUBLIC_URL` to that exact address. The payment return URL retains the `/premium` prefix. Keep the billing process named `mom-manager` on loopback port 8787. The owner requested that the first application's configuration remain unchanged: use the separate sites in [the IP HTTPS setup](deploy/IP-HTTPS.md). Obtain an IP certificate first, then add the following locations to the **new mom-manager HTTPS server block**, not the original application's block. Do not disable certificate validation in the Android app.

```nginx
location = /premium {
    return 308 /premium/;
}
location ^~ /premium/ {
    proxy_pass http://127.0.0.1:8787/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_connect_timeout 5s;
    proxy_read_timeout 60s;
    client_max_body_size 64k;
    access_log off;
}
```

The trailing slash on `proxy_pass` is required: Nginx removes `/premium/` before forwarding to the billing server. Do not replace existing API locations or restart `ea-soft-api` for this setup. Check for port and route conflicts first; validate with `nginx -t` before reloading Nginx.

Place the gateway files in `/var/www/mom-manager/` and create a server-private `.env` there. No database is required. Start a separate PM2 process from that directory after confirming no existing process uses that name:

```bash
pm2 start start.mjs --name mom-manager --node-args="--env-file=.env"
```

Only run `pm2 save` after the billing process and HTTPS routes have been checked. Configure the Paystack webhook as `https://104.248.239.23/premium/paystack/webhook`. After deployment succeeds, set the app's `VITE_PREMIUM_API_URL=https://104.248.239.23/premium` and build/sync manually. Test keys simulate payments; live collection requires switching the server to a live key.
