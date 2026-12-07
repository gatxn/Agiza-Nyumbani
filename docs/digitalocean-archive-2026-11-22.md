# DigitalOcean app archived — 2026-11-22

Billing was ended on 2026-11-22 by **archiving** the DigitalOcean App Platform app
`agiza-nyumbani` (not destroying it). This file records what was running and what
you need to bring it back.

## What was running (billing: ~$3.75 for Nov 1-22, ~$4.55 estimated for November)

| Item | Value |
|---|---|
| App name | `agiza-nyumbani` (app id `24b4ea1a-b5fe-4a18-96b8-1daa99d2cf32`) |
| Project / region | `first-project` / FRA1 (Frankfurt) |
| Web service | `agiza-nyumbani`, built from `/Dockerfile`, port 5500, `apps-s-1vcpu-0.5gb`, 1 instance (the billable part, about $5/month) |
| Static site | `frontend` (index.html / static, no build step, free) |
| Source | GitHub repo `gatxn/Agiza-Nyumbani`, branch `main`, deploy on push |
| Health check | `GET /api/config` on port 5500 |
| Routing | `/api` and `/images` go to the web service, everything else to the static site |
| Domain | `agizanyumbani.com` (primary, DigitalOcean DNS zone `agizanyumbani.com`) |
| Alerts | Failed deployment and failed domain configuration (email) |

The live app spec was identical to `.do/app.yaml` in this repo, except that the repo
version also declares the AzamPay settings, which were never deployed.

## What lived only inside DigitalOcean (not in the repo)

Secret values, stored encrypted, which DigitalOcean cannot show again:

- `DATABASE_URL` (Supabase Session Pooler connection string)
- `COOKIE_SECRET`
- `RESEND_API_KEY`

Plain settings (also in `.do/app.yaml`): `HOST=0.0.0.0`, `COOKIE_SECURE=1`,
`CORS_ORIGINS=https://agizanyumbani.com,https://www.agizanyumbani.com`,
`DB_POOL_MIN_SIZE=2`, `DB_POOL_MAX_SIZE=10`,
`RESEND_FROM_EMAIL=Agiza Nyumbani <noreply@agizanyumbani.com>`.

## Not affected by the archive

- The Supabase Postgres database and all its data (separate account).
- The Resend email account and the GitHub repo.
- The domain registration at Namecheap and the DigitalOcean DNS records for the domain.
- Your code. Nothing here was committed or pushed.

## Bringing it back later

1. Billing: put a working card back on DigitalOcean (Account -> Billing -> Payment Methods).
2. Domain: make sure Namecheap has the registrant email verified and the nameservers set
   to `ns1/ns2/ns3.digitalocean.com` (it was suspended in Oct 2026 until verified).
3. Restore the app: cloud.digitalocean.com/apps -> `agiza-nyumbani` -> **Restore app**
   (the button at the top of the page; confirmed present on 2026-11-22). If that is ever
   unavailable, create a new app from `.do/app.yaml` (`doctl apps create --spec .do/app.yaml`).
   DigitalOcean says an archived app is free for up to 3 months, so restore or decide
   before about 2027-02-22.
4. Re-enter the secrets in the app's Environment Variables. Find the values in your local
   `.env`, Supabase (database password) and Resend (API key). Make a new `COOKIE_SECRET`
   (any long random string): users will simply have to log in again.
5. For live payments add `PAYMENT_PROVIDER=azampay`, `AZAMPAY_ENV=production`,
   `PUBLIC_BASE_URL`, `AZAMPAY_APP_NAME`, `AZAMPAY_CLIENT_ID`, `AZAMPAY_CLIENT_SECRET`,
   `AZAMPAY_API_KEY`, `AZAMPAY_CALLBACK_PASSWORD` (see the README "Payments (AzamPay)" section).
6. Push the code (the AzamPay and UI work is still uncommitted) and wait for the deploy,
   then check `https://agizanyumbani.com/api/config`.

## Billing still to come

The November usage (about $4.55) is invoiced on 2026-12-01 and charged to the Visa
ending 0684. Do not remove that card before the charge goes through.
