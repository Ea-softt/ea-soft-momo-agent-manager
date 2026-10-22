# Admin setup

The app uses its existing phone/password screen for both Agent and Admin sign-in, without a role dropdown. Enter **0541021978** in the Agent contact number field and use the server-configured password to sign in as admin. Only that number contacts the server during sign-in; all other numbers use the existing offline agent authentication. Admin authorization is checked on the server; changing the local login or request role cannot grant admin rights. An admin session lasts one hour and stays in memory in the app, not in financial backups or local storage.

## Configure the server

Deploy the updated backend files, including `admin.mjs`, `admin.test.mjs`, and `hash-admin-password.mjs`. The deployment helper includes them. Configure these server-private settings in `.env`:

```dotenv
ADMIN_PHONE=0541021978
ADMIN_PASSWORD_HASH=<generated hash>
ADMIN_DATA_PATH=./data/admin.json
```

Generate the hash in the server terminal. Use the same password as your agent login if you want matching credentials; the server cannot read the password saved on your phone. Use 12–128 characters. This Bash command reads it without echoing and prints only its hash:

```bash
read -rs -p 'Admin password: ' momo_admin_password
printf '\n'
printf '%s' "$momo_admin_password" | npm run admin:hash-password --silent
unset momo_admin_password
```

Copy the resulting `scrypt:...` value into `ADMIN_PASSWORD_HASH`, preserve the existing Paystack secret and configuration, then restart only the `mom-manager` process with its updated environment. Changing the admin password hash invalidates existing admin sessions. Leaving the hash empty disables the admin registry and retains the existing stateless gateway behavior.

Build and sync the updated Android app so Admin sign-in and user reporting are available. No deployment or app release is performed by creating these source files.

## Dashboard behavior

- Price changes persist in `admin.json` and apply to new MTN payment claims and Paystack recovery checkouts. A pending MTN claim retains the price recorded when it was started, even after restart. Paid days already granted do not change. `MONTHLY_PRICE_PESEWAS` supplies the initial price only; the saved admin price takes precedence thereafter.
- Users are grouped by their app sign-in phone number. The count begins with updated apps that connect; previously installed apps are not a historical inventory. The number, company name and email are app-reported, not proof of ownership. New registrations collect email; existing agents can add or edit it in agent settings. The dashboard displays and searches email after the app reports online. Older records without email display a dash.
- Activity is separate from Premium: Active means an app was seen within 24 hours. Foreground apps report every five minutes and on return to the app. Hidden, closed or offline apps do not send activity. Inactive does not mean an account is disabled.
- Premium shows the latest protected local app status report or a newly verified payment, with the source labelled. Reports do not grant access and are not independently verified by the server. Existing local paid days can appear through reporting; old payment history is not imported. Expiry continues to progress when users are offline, but reinstallations and other offline changes appear only after reconnection. A user is shown as Premium-valid if any tracked installation has a valid reported or verified paid period.
- Verified purchase and recovery references are recorded once per installation for reporting and accumulated expiry. New Premium purchases require manual MTN claim approval; paid local-password recovery remains verified through Paystack. Reporting never restores local Premium days after reinstalling; new referral bonuses are fetched independently by the Android plugin and credited once to their assigned installation.
- New Premium payments use the MTN cash-in claim queue. Review the carrier transaction ID, agent phone, amount and recipient against the company's own merchant records before approving or rejecting. Approval creates a 30-day grant for the claim's original installation; the app fetches it over HTTPS and stores it in protected Android storage. The user-entered PIN and full carrier receipt are never collected.

## Referral rewards

With admin enabled, the updated server also supports referrals. Every user can find their personal three-digit code, such as `231`, in the Referrals menu, which is available before purchasing Premium, or under Settings → Refer a new agent. New users may enter another user's code during registration. Registration and agent sign-in still work offline: the app saves the code and checks it on its next connection, before opening the first paid checkout. Invalid codes can be corrected or removed in Referrals before payment.

The three-digit format provides 1,000 unique codes (`000` through `999`). Codes are never reused or duplicated. If all are assigned, new code allocation reports that capacity is exhausted while ordinary paid checkouts continue to work. Older long codes are replaced with a unique short code when the owner refreshes their referral details; phone-based attribution and reward history are preserved. Ask the referrer for their current short code if an older registration code is still pending.

The first verified 30-day Premium payment from the referred phone creates two separate 3-day rewards, one for the new user and one for the referrer. An unpaid checkout, failed payment, repeated verification, renewal or reinstall cannot generate that pair again. Multiple distinct referred users can earn further rewards for the referrer. Existing users can share their own code but cannot attach a new-user referral after registration or payment. Self-referrals and changing an accepted referring code are rejected.

The new user's reward is assigned to the paying installation. The referrer's reward is assigned to their most recently seen installation at the time of qualification. Android fetches rewards directly from the allowlisted HTTPS server, verifies their phone/installation, and saves each grant identifier alongside the protected Premium balance. Each reward adds exactly three days to unused days, or starts three days when the balance has expired or is empty. Offline referrers receive rewards on their next connection; foreground apps check every five minutes and on resume. Already-applied reward identifiers survive later purchases and app restarts. Reinstalling cannot replay or move a previously assigned reward onto the new installation.

Both backend and updated Android app must be deployed for actual referral credit. Browser previews can display codes and status but cannot apply Android Premium grants. Existing paid balances stay local, and legacy payment history is not imported. The server registry now also stores referral codes, attribution, first-payment flags and reward identifiers. Back it up to preserve attribution and prevent duplicate awards.

## Storage and endpoints

With admin enabled the server now persists phone numbers, company names, agent email addresses, installation hashes, activity timestamps, reported/verified Premium expiry, verified payment reference identifiers, pending manual payment claims including carrier transaction IDs, review status, and the chosen price. It does not store MoMo PINs, agent passwords, raw claim tokens, card details, or full carrier/Paystack receipts. Keep the data directory private and back up `admin.json`; it is excluded from Git. Reporting and payment claims store the SHA-256 hash of the installation identity, not its raw value.

`GET /app/config` exposes the current price and feature availability. `POST /app/heartbeat` accepts installation reports. MTN claim creation, carrier-ID submission and claim status use `POST /purchase/manual/start`, `/purchase/manual/submit` and `/purchase/manual/status`. `POST /admin/login` validates the configured phone/password and returns a short-lived bearer session. `GET /admin/dashboard`, `POST /admin/price` and `POST /admin/manual-payments/review` require that session. Do not put the admin password hash or Paystack secret in a `VITE_` variable or the APK.

Run `npm test` in this directory and `npm run build` from the repository root before deploying. Test the configured credentials and a live Android checkout after deployment.
