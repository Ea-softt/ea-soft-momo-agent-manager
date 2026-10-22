# Secure mom-manager without a domain

The existing `/etc/nginx/sites-enabled/ea-soft-api` file and PM2 process stay unchanged. The files here create two separate Nginx sites. The HTTP site serves certificate challenges for the IP; its ordinary requests still proxy to the existing port-3000 app with the same headers and timeouts supplied by the owner. It does not expose Premium passwords or billing sessions over HTTP.

Let’s Encrypt supports IP certificates with the short-lived profile. Certbot **5.4 or later** supports IP certificates using webroot validation without stopping Nginx. These certificates last about six days, so automatic renewal and a reload hook are required. See [the official setup announcement](https://letsencrypt.org/2026/03/11/shorter-certs-certbot).

## Preparation

Check `certbot --version` first. If missing or older than 5.4, install a current Certbot in a dedicated Python virtual environment (do not replace Ubuntu's system Python):

```bash
apt-get update
apt-get install -y python3-venv
python3 -m venv /opt/mom-manager-certbot
/opt/mom-manager-certbot/bin/pip install 'certbot>=5.4,<6'
/opt/mom-manager-certbot/bin/certbot --version
```

These instructions use the dedicated `/opt/mom-manager-certbot/bin/certbot` binary thereafter. If a compatible Certbot is already installed, use its existing binary and renewal mechanism instead; do not configure a second competing renewal job.

The supplied server already has `certbot.timer`, but its service originally runs `/usr/bin/certbot` version 2.9. Keep that timer and install the supplied service override instead of adding another timer:

```bash
mkdir -p /etc/systemd/system/certbot.service.d
cp /var/www/mom-manager/deploy/certbot-service-override.conf /etc/systemd/system/certbot.service.d/mom-manager.conf
systemctl daemon-reload
systemctl show certbot.service --property=ExecStart
/opt/mom-manager-certbot/bin/certbot renew --dry-run --no-random-sleep-on-renew --run-deploy-hooks
```

The effective `ExecStart` must use `/opt/mom-manager-certbot/bin/certbot`. This preserves the existing twice-daily schedule and upgrades its renewal client. Use this existing-timer approach on the supplied server; do not additionally enable `mom-manager-certbot-renew.timer`.

Upload the gateway source and these deployment files to `/var/www/mom-manager/`. Do not overwrite another app in that directory: inspect it first. Create a private server `.env` from the example and configure the Paystack test key there, `PUBLIC_URL=https://104.248.239.23/premium`, `MONTHLY_PRICE_PESEWAS=550`, and the admin settings in [ADMIN.md](../ADMIN.md); the updated app needs the admin registry for MTN payment review. No SQL database is used. For an older billing deployment, stop `mom-manager` and run the legacy database cleanup described in `premium-server/README.md`. Start `mom-manager` as a separate PM2 process, checking its existing name and port 8787 first.

## Certificate validation site

Inspect all existing port-80 and port-443 sites and firewall rules first. Confirm there is no conflicting site for `104.248.239.23`. Permit incoming TCP 80 and 443 in the server/cloud firewalls while preserving SSH access. Do not stop Nginx or replace the existing app's configuration.

```bash
mkdir -p /var/www/mom-manager/acme/.well-known/acme-challenge
cp /var/www/mom-manager/deploy/mom-manager-http.conf /etc/nginx/sites-available/mom-manager-http
ln -s /etc/nginx/sites-available/mom-manager-http /etc/nginx/sites-enabled/mom-manager-http
nginx -t
```

Only reload Nginx when its configuration check succeeds:

```bash
systemctl reload nginx
```

Write a temporary, nonsensitive challenge test file and verify that `http://104.248.239.23/.well-known/acme-challenge/TEST-FILENAME` serves it from outside the server before requesting a certificate. Remove the test file afterward. Verify that the old app still serves its ordinary HTTP routes.

## Issue and renew the certificate

Request the publicly trusted IP certificate. Certbot will prompt for account information and agreement as needed; keep those entries on the server.

```bash
/opt/mom-manager-certbot/bin/certbot certonly --preferred-profile shortlived --webroot --webroot-path /var/www/mom-manager/acme --ip-address 104.248.239.23 --cert-name 104.248.239.23 --deploy-hook 'nginx -t && systemctl reload nginx'
```

Do not use `--staging` certificates in the Android app; they are untrusted. You can validate issuance first with staging using separate Certbot config/work/log directories, then request the production certificate above. Never add `--insecure` or disable Android certificate checks.

When issuance succeeds, install the separate HTTPS site:

```bash
cp /var/www/mom-manager/deploy/mom-manager-https.conf /etc/nginx/sites-available/mom-manager-https
ln -s /etc/nginx/sites-available/mom-manager-https /etc/nginx/sites-enabled/mom-manager-https
nginx -t
```

Reload only after the check passes. For the dedicated virtual-environment Certbot, install the supplied renewal service and timer:

```bash
cp /var/www/mom-manager/deploy/mom-manager-certbot-renew.service /etc/systemd/system/
cp /var/www/mom-manager/deploy/mom-manager-certbot-renew.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now mom-manager-certbot-renew.timer
systemctl list-timers mom-manager-certbot-renew.timer
/opt/mom-manager-certbot/bin/certbot renew --dry-run
```

The timer checks renewal twice daily, and the stored deploy hook reloads Nginx after renewal. If using an existing compatible Certbot installation, use its existing renewal mechanism instead of these virtual-environment unit files. Monitor expiry; a six-day certificate cannot rely on occasional manual renewal.

## Verify before activating the Android app

1. Verify HTTPS from outside the server without bypassing certificate checks.
2. Check `https://104.248.239.23/premium/health` returns `{"service":"mom-manager","status":"ok"}` and that `/premium/access` rejects requests without sign-in credentials.
3. Confirm the first app's existing HTTP routes and PM2 process remain healthy.
4. Configure the Paystack test webhook as `https://104.248.239.23/premium/paystack/webhook` and test a complete checkout and webhook.
5. Set the Android build's `VITE_PREMIUM_API_URL=https://104.248.239.23/premium`, then build and sync manually. Keep the secret key only on the server.
