# Premium billing server

This server grants one **30-day trial per account**, warns within the final five days, and charges **GH₵5.50 for 30 more days** through hosted Paystack checkout. A new installation signs into the same phone/password account; it does not create a second trial. Renewals extend from the later of the current expiry or the payment verification time. Carrier transactions continue through USSD; Paystack is used only for the app subscription.

## Setup

1. Use Node.js 22.13 or later (the supplied server uses 22.23.2). No additional npm dependencies are required. Node's built-in SQLite is available without an extra flag from 22.13; see [Node SQLite documentation](https://nodejs.org/download/release/latest-jod/docs/api/sqlite.html).
2. Copy `.env.example` to `.env` in this directory. Configure `PAYSTACK_SECRET_KEY` on the server only, `PUBLIC_URL`, and a durable `DATABASE_PATH`. Keep the default `MONTHLY_PRICE_PESEWAS=550` for GH₵5.50.
3. Run `npm start` here behind an HTTPS reverse proxy. Bind to loopback by default. Set `ALLOWED_ORIGINS` to the exact app origins (`https://localhost` for the current Capacitor Android app) and any approved web deployments. Check your proxy's timeouts and request limits; do not expose the internal HTTP listener directly.
4. In the Paystack dashboard, configure the webhook URL to `https://YOUR-SERVER/paystack/webhook`. Use matching test keys for testing, then your live key for real payments.
5. Copy `react-momo-agent/.env.example` to `react-momo-agent/.env` and set `VITE_PREMIUM_API_URL=https://YOUR-SERVER`. Build and sync the Android app manually using the normal project commands. No Paystack secret or public key needs to be packaged in the app.

Without `VITE_PREMIUM_API_URL`, existing installations retain their current behavior; **Premium enforcement and real payments are not active until the server is deployed and this setting is built into the app**. Do not ship an enforcing release without deploying the persistent server first.

## Account and access behavior

The existing device password/fingerprint remains the local record lock. On first use of Premium, the agent registers a separate durable account using that same sign-in phone, a receipt email, and a Premium password (they can use their app password). Subsequent device sign-ins reuse a private saved server credential after local unlock. After uninstalling, create the local device login using the original phone, then choose **Sign in to Premium** with the original Premium password. The server returns the original expiry. Changing a device password does not change the server password.

The server has unique phone and email constraints, password hashes, expiring opaque sessions, and request throttling. Phone/email ownership is **not verified by OTP** in this implementation: it prevents trial resets for the same account after reinstalling, but does not prevent a person using a different identity to obtain another trial. Add verified identity enrollment if stronger anti-abuse controls are required. There is no self-service password reset yet; any future recovery must preserve the existing account and its trial dates.

Daily use, app restarts, resume, expiry checks and reminders work offline. Android keeps the activated entitlement in a separate private `agent_premium.sqlite` database, outside financial backups and cashbook resets. The entire access record and time checkpoint use AES-256-GCM with a non-exportable Android Keystore key, fresh IVs and authentication bound to the agent phone. Modified ciphertext, IVs or copied records from another phone fail verification; plaintext legacy clock columns no longer control expiry. Existing version-1 records migrate once to encrypted storage; later schema downgrades cannot re-enable plaintext migration when the encryption key exists. Unverifiable cache requires activation to recover the original server entitlement, never a fresh trial. Browser previews use separate localStorage and do not have the Android Keystore protection.

Same-boot timing uses Android elapsed realtime (including sleep); after reboot it uses nonnegative wall-clock elapsed time and never moves the stored trusted time backward. Without a trusted external clock, deliberate clock manipulation across reboot cannot be completely prevented; this is an app-level gate, not protection against a modified APK.

An internet connection is required only for the one-time activation/restore step and for checkout/payment verification. Missing local records never create a second free trial. After uninstalling, Android deletes the private database: signing into the original server account online once restores its original trial/paid expiry. Regular startup does not fetch `/access`, verify payments, or poll the network. A pending payment can be confirmed explicitly after restarting the app; only an actively initiated checkout enables payment polling. Successful verification saves the renewed expiry locally for offline use.

An in-app banner highlights the final five days; it is not a background push notification. The expired gate blocks new interaction while keeping an already running transaction mounted so its final receipt can be saved.

Payment is one-off renewal, not automatic debit. Checkout supports card and Ghana mobile money through Paystack. Only authenticated server verification of a successful payment with the expected reference, amount, currency, and account metadata grants access. Browser return URLs and client success messages do not grant access. Webhooks validate the raw-body HMAC signature and retrieve the transaction from Paystack. Unique references and transaction IDs prevent duplicate credits; checking payment also recovers a missed webhook.

Preserve and back up the billing SQLite database (use SQLite's backup API or stop the server for a consistent backup). Never delete an account's trial history to reset a device login. A recovered Premium subscription does not recover phone-local financial records deleted by uninstalling; use the app's separate record backup for those.

## Checks before production

Run `npm run check:paystack` to confirm the configured key is accepted using a read-only Paystack settings request. It does not create a payment or print your key. The expected result is `accepted: true` with HTTP 200. Network failures are reported separately from rejected keys.

Run `npm test` here. Test checkout on a phone with Paystack test keys, verified webhook delivery, failed/cancelled payment, duplicate webhook delivery, early renewal, expiry, and reinstall/login with the same account. Confirm your Paystack account is enabled for GHS and the configured payment channels. Real payment testing and deployment need the owner's Paystack credentials and hosting address.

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
}
```

The trailing slash on `proxy_pass` is required: Nginx removes `/premium/` before forwarding to the billing server. Do not replace existing API locations or restart `ea-soft-api` for this setup. Check for port and route conflicts first; validate with `nginx -t` before reloading Nginx.

Place the billing files in `/var/www/mom-manager/`, create a server-private `.env` there, and keep `DATABASE_PATH` on persistent storage. Start a separate PM2 process from that directory after confirming no existing process uses that name:

```bash
pm2 start start.mjs --name mom-manager --node-args="--env-file=.env"
```

Only run `pm2 save` after the billing process and HTTPS routes have been checked. Configure the Paystack webhook as `https://104.248.239.23/premium/paystack/webhook`. After deployment succeeds, set the app's `VITE_PREMIUM_API_URL=https://104.248.239.23/premium` and build/sync manually. Test keys simulate payments; live collection requires switching the server to a live key.
