# Premium billing server

Premium costs **GH₵5.50 for 30 days** through hosted Paystack checkout. New accounts have no free trial. First payment starts at verification time; renewals add 30 days to the later of verification time or the existing paid expiry. Unused legacy trial time is never added. On the first updated server startup, a one-time migration recalculates existing subscriptions from verified payment history to remove old trial bonuses while preserving every paid month. Carrier transactions continue through USSD; Paystack is used only for the app subscription.

After deploying, agents with an old offline expiry can select **Confirm Premium** online once to save the corrected expiry on their phone. Daily use then remains offline. New financial accounts start with zero cash and zero float; existing balances are preserved.

The app uses `direct: true` for checkout. Accounts without a saved email open a
fixed-amount Paystack payment page that collects email on Paystack. Each page has
an unpredictable order reference and account metadata. The callback and signed
webhook retrieve the authoritative transaction before crediting one month;
pending-payment checks can recover a missed callback or webhook. Deploy the
updated server before running the app with this direct checkout flow.

Normal app checkout uses public `/purchase/start` and `/purchase/verify` routes;
it never validates a Premium password. The app's local sign-in still protects
records. Checkout creates a 24-hour random purchase capability bound to the
contact number, Android device hash and one order. Only that order's verified
payment can issue billing credentials and save offline access. An existing paid
subscription, another order or a client success flag cannot satisfy a new purchase.
Existing server passwords are preserved and no password reset occurs in checkout.

## Setup

1. Use Node.js 22.13 or later (the supplied server uses 22.23.2). No additional npm dependencies are required. Node's built-in SQLite is available without an extra flag from 22.13; see [Node SQLite documentation](https://nodejs.org/download/release/latest-jod/docs/api/sqlite.html).
2. Copy `.env.example` to `.env` in this directory. Configure `PAYSTACK_SECRET_KEY` on the server only, `PUBLIC_URL`, and a durable `DATABASE_PATH`. Keep the default `MONTHLY_PRICE_PESEWAS=550` for GH₵5.50.
3. Run `npm start` here behind an HTTPS reverse proxy. Bind to loopback by default. Set `ALLOWED_ORIGINS` to the exact app origins (`https://localhost` for the current Capacitor Android app) and any approved web deployments. Check your proxy's timeouts and request limits; do not expose the internal HTTP listener directly.
4. In the Paystack dashboard, configure the webhook URL to `https://YOUR-SERVER/paystack/webhook`. Use matching test keys for testing, then your live key for real payments.
5. Copy `react-momo-agent/.env.example` to `react-momo-agent/.env` and set `VITE_PREMIUM_API_URL=https://YOUR-SERVER`. Build and sync the Android app manually using the normal project commands. No Paystack secret or public key needs to be packaged in the app.

Without `VITE_PREMIUM_API_URL`, existing installations retain their current behavior; **Premium enforcement and real payments are not active until the server is deployed and this setting is built into the app**. Do not ship an enforcing release without deploying the persistent server first.

## Account and access behavior

The existing device password/fingerprint remains the local record lock. First setup uses company name, phone, and app password; that password automatically activates the durable billing account without asking for an email. Reinstall registration conflicts sign into the existing account and recover its original expiry. An already enrolled offline entitlement skips activation requests. If an older account used another Premium password, its original password is still required to recover access. Changing a device password does not change the server password.

Email is collected only for payment. Accounts without email use an internal `phone:NUMBER` marker in the existing unique/non-null email column; it is not an email address and is never sent to Paystack. Checkout returns HTTP 428 until the app submits a real payment email, which is saved for later renewals. Existing email accounts and all trial/paid dates are preserved; this update needs no schema migration.

For this change, upload `billing.mjs`, `server.mjs`, and `billing.test.mjs` to `/var/www/mom-manager/`, then run `npm test && pm2 restart mom-manager --update-env` from that directory. Do not replace `.env` or the billing database, or restart `ea-soft-api`. Deploy these server files before building the app with phone-only activation.

The server has unique phone and email constraints, password hashes, expiring opaque sessions, and request throttling. New account registration requires a device fingerprint; missing IDs cannot use the previous phone-only registration endpoint to receive another trial. A durable `trial_devices` table holds the earliest trial end and is updated atomically with account registration. Device hashes are derived from a namespaced hash of Android's `Settings.Secure.ANDROID_ID`, not a random install ID or MAC address. No raw hardware identifiers are stored on the server.

Existing installations enroll once online using their original account and expiry, either automatically after password sign-in or through Activate the app when using a saved credential/fingerprint. They then return to offline daily use. Devices used only with older app releases cannot be recognized retroactively until their original account enrolls. New phone accounts on a used device inherit its trial expiry but do not inherit another account's paid subscription; paid access is restored with the original account. Device binding can shorten a later account's trial to the device's earlier trial end, while preserving paid-until dates.

This protects normal app-data/cache clearing and reinstalling with the same signing key and Android user. Android ID can change after a factory reset, signing-key change, or switching Android users/work profiles; see [Android ID documentation](https://developer.android.com/reference/android/provider/Settings.Secure#ANDROID_ID). Keep the APK signing key consistent. IDs are client-supplied, so this is not hardware attestation or protection against a modified/rooted client or forged API requests. Phone/email ownership is not OTP-verified.

## Paid password recovery

Both device sign-in and Premium sign-in offer **Forgot password? Pay to regain access**. Recovery costs the normal GH₵5.50 renewal and adds 30 days once, preserving remaining access and original trial history. It works only for an account/device pair already linked in `account_devices`. Older installations can enroll through their private saved server session; Android sends that session directly to the allowlisted billing host, never to the locked JavaScript UI. An unknown device without a saved session cannot reset somebody else's account merely by paying.

`/recovery/start` creates a checkout and a hashed, 24-hour recovery capability tied to account, device and payment reference. `/recovery/verify` retrieves the authoritative Paystack result. `/recovery/complete` requires verified payment before updating the server password, revoking prior sessions and returning fresh access. Failed, pending, abandoned and mismatched payments cannot reset a password. Completion is retryable with the same password without extending access again; a completed capability cannot set another password. Recovery capabilities expire after 24 hours, so complete the flow promptly.

The native Android plugin independently posts completion to `https://104.248.239.23/premium` over verified HTTPS before replacing its local salted password hash, disabling the old fingerprint credential, and saving the encrypted offline entitlement. Financial records are never reset by recovery. Re-enable fingerprint in Settings afterward. Browser previews do not support paid local-password replacement. If the billing address changes, update the native recovery allowlist and rebuild the app as well as updating the web environment.

Deploy the updated billing files before the Android app. New `account_devices` and `recovery_sessions` tables are added automatically without deleting existing accounts, payments or device trial records. The one-time binding version update enables recovery for existing installations; daily use remains offline after enrollment.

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
