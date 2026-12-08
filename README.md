# Agiza Nyumbani - Multi-Vendor Marketplace

A Tanzanian multi-vendor marketplace for goods and bookable services, with
mobile-money payments, vendor and driver portals and an admin console. The
backend is Python (FastAPI) on PostgreSQL; the frontend is a vanilla
JavaScript single-page app. English and Kiswahili.

The system is built the **component-based** way: published components
(FastAPI, Pydantic, psycopg, cryptography, PyJWT, …) and hosted services
(Supabase, Resend, Google sign-in, AzamPay, Pesapal) are integrated through
small original adapter components rather than written from scratch.

**Live (sandbox payments):** https://agiza-nyumbani.onrender.com

| Document | What it covers |
|---|---|
| [Technical report (PDF)](docs/Agiza-Nyumbani-Technical-Report.pdf) | Architecture, component selection, integration, testing, challenges |
| [docs/components.md](docs/components.md) | Every reused component: source, version, licence, API docs, why it was chosen |
| [docs/diagrams/](docs/diagrams/) | UML component diagram and payment sequence diagram |
| [docs/testing.md](docs/testing.md) | Test suites, integration test cases and recorded results |
| [docs/demo-script.md](docs/demo-script.md) | A 15-minute walkthrough naming each component as it is used |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Licences of all reused components |

---

## 🌟 Key Capabilities & Feature Matrix

### 🛒 1. Customer Experience
- **Live Search & Auto-Suggest**: Instant autocomplete by listing title, description, vendor name, and category with keyboard navigation.
- **Dynamic Category & Multi-Criteria Filtering**: Filter by listing type (Goods vs Services), price range slider, star rating, stock availability, and verified vendors.
- **Sorting & View Toggle**: Sort by Relevance, Price (Asc/Desc), Rating, and Popularity; switch between Grid and List layouts.
- **Product Details & Interactive Magnifier**: High-res multi-image gallery with thumbnail switcher and hover zoom lens, full specifications table, and verified vendor profile.
- **Customer Reviews & Distribution**: 5-star rating progress bars and verified review submission form.
- **Interactive Service Booking Wizard**: Multi-step calendar, available time slot selector, special notes input, and instant confirmation reference.
- **Slide-Over Cart & Multi-Step Checkout**: Quantity stepper, address form with an optional "use my current location" drop-off point, payment by **mobile money** (M-Pesa, Mixx by Yas / Tigo Pesa, Airtel Money, HaloPesa, AzamPesa through AzamPay) or **cash on delivery**, and a printable tax invoice. One checkout with several vendors is one payment, split into one order per vendor.
- **Customer Portal**: Profile editor, live order tracking timeline (`Placed` → `Processing` → `Shipped` → `Delivered`), appointment manager, and order cancellation.

### 🏪 2. Vendor Portal
- **KPI Performance Bar**: Gross Revenue (TZS), Total Orders, Scheduled Bookings, and Low Stock alerts.
- **Catalog & Inventory Manager**: Create, edit, and delete physical products and bookable services with image URLs, fixed/hourly pricing, stock levels, and service durations.
- **CSV Bulk Import & Export**: One-click catalog export to CSV and bulk import from CSV with live parser.
- **Service Appointments Manager**: Calendar & table view with **Accept**, **Decline with Reason**, and **Reschedule** actions.
- **Order Fulfillment Tracker**: Update customer order status (Processing, Shipped, Delivered).
- **Business Profile & Compliance**: Edit business name, bio, operating address, category, and legal permit verification status.

### 🛡️ 3. Administrator Control Center
- **Vendor Approval Queue**: Review vendor applications, inspect business details, preview legal permit documents, and **Approve** or **Reject with Feedback**.
- **14-Day Payment & Revenue Dashboard**: Interactive SVG revenue volume chart, per-day transaction ledger, 10% platform commission calculation, and payout reconciliation.
- **User Account Management**: Search users, toggle Active/Suspended status, and view verification state.
- **Category Taxonomy Manager**: Add and manage platform categories and subcategories.

### 🛵 4. Delivery Driver Portal
- **Driver registration with admin approval**, online/offline toggle and live location.
- **Automatic dispatch**: each confirmed order is assigned to the nearest online driver; if none is online, the delivery waits in an open pool that drivers can claim.
- **Delivery status flow**: picked up → in transit → delivered (or failed with a reason). Cash-on-delivery orders become paid when delivered.

---

## 🔑 Authentication & Demo Accounts

Sign in through the **unified Sign In form** (email/username + password, or *Continue with Google*). Account type is determined securely by the trusted user store — there is no role selector.

A fresh database is seeded with four demo accounts (a customer, an approved
vendor, a pending vendor and an administrator). Their usernames and
passwords are in `seed()` in [server/db.py](server/db.py). Because that file is
public, **change those passwords or delete those accounts on any deployment
that real people can reach.**

Once signed in, a normal `USER` account can switch between **Customer** and **Vendor** modes from the User Hub.

---

## 🚀 Running Locally

1. Install Python dependencies (exact versions are pinned):
   ```bash
   pip install -r requirements.txt        # to run the app
   pip install -r requirements-dev.txt    # also needed to run the tests
   ```
2. Get a PostgreSQL database (required — SQLite was migrated away from so the
   app can run as multiple scaled-out backend replicas). Any managed Postgres
   works for local dev too: [Neon](https://neon.tech) and
   [Supabase](https://supabase.com) both have free tiers and hand you a
   connection string in under a minute. A local `postgres` install works too.
3. Copy `.env.example` to `.env` and set `DATABASE_URL` to that connection
   string (also configure Google Sign-In / payment keys here if needed).
4. Start the full backend + frontend server:
   ```bash
   python -m server.main
   ```
   The first boot creates and seeds the schema automatically.
5. Open your browser at **`http://127.0.0.1:5500/index.html`** (API docs at `http://127.0.0.1:5500/api/docs`,
   component health at `http://127.0.0.1:5500/api/health`).

### Running the tests

| Command | Needs | What it checks |
| --- | --- | --- |
| `python tests/test_component_contracts.py` | nothing (no database, no network) | Each original component's interface and how failures of the reused components surface (Resend, Google/PyJWT, psycopg outage, Pydantic validation) |
| `python tests/test_azampay_unit.py` | nothing | AzamPay adapter: phone numbers, amounts, token handling, RSA signature checks |
| `python tests/test_azampay_flow.py` | `DATABASE_URL` | Full payment lifecycle through the real app, in a private schema it creates and drops |
| `python tests/test_integration.py` | `DATABASE_URL` | Sign-up with emailed code, catalog, cart, checkout, bookings, vendor/admin rules, in a private schema it creates and drops |
| `python tests/test_pesapal_flow.py` | `DATABASE_URL` | Pesapal hosted checkout: redirect, IPN, status polling, failures, bookings, in a private schema it creates and drops |

The three database suites never touch the application's own tables. See
[docs/testing.md](docs/testing.md) for the test cases and recorded results.

> Note: `run.py` is a static-file-only server (no backend API). Use `python -m server.main` for the complete marketplace.

### Deploying for production / at scale

See [Dockerfile](Dockerfile) and [.do/app.yaml](.do/app.yaml) — the live
deployment is a single DigitalOcean App Platform app with two components: the
backend runs as a container built from the Dockerfile (any host that runs
containers works — the app spec is just the DigitalOcean-specific version of
that), and the static frontend is a Static Site component in the same app.
`ingress` rules in the app spec route `/api/*` and `/images/*` to the backend
and everything else to the static site, so the browser only ever sees one
origin (`agizanyumbani.com`). Because the database is no longer a local
SQLite file, the backend container can safely run as multiple replicas behind
a load balancer — the app's **instance_count** in `.do/app.yaml` (or your
host's equivalent) is the actual scaling knob.

---

## ☁️ Deployment & Infrastructure

> **Status (December 2026):** the system runs on **Render's free tier** at
> https://agiza-nyumbani.onrender.com: one Docker web service built from this
> repository's `Dockerfile`, serving both the site and the API, with
> `PAYMENT_PROVIDER=pesapal` and `PESAPAL_ENV=sandbox` (test payments only).
> Settings are Render environment variables (same names as `.env.example`).
> The free service sleeps after 15 minutes idle, so the first visit takes about
> a minute. The DigitalOcean app was **archived on 2026-11-22** to stop billing,
> so `https://agizanyumbani.com` is offline; its configuration is preserved
> in [docs/digitalocean-archive-2026-11-22.md](docs/digitalocean-archive-2026-11-22.md).
> The table below describes that DigitalOcean setup.

The project is designed to run on a single custom domain,
**`https://agizanyumbani.com`**, backed by DigitalOcean App Platform for both
the frontend and backend. Deploy config lives in [.do/app.yaml](.do/app.yaml).

| Platform | Role | Cost today | What triggers a paid upgrade |
| --- | --- | --- | --- |
| **DigitalOcean App Platform** | One app (`agiza-nyumbani`, Frankfurt/FRA1) with two components: the `frontend` Static Site (this repo's `index.html` / `static/`, free) and the `agiza-nyumbani` Web Service (runs this repo's Dockerfile). `ingress` rules route `/api/*` and `/images/*` to the backend, everything else to the static site. | **~$5/month** (Basic instance, `apps-s-1vcpu-0.5gb`) — this is the one platform actually being paid for | Only if you need more CPU/RAM/instances than the current 512MB/1 instance — resizeable anytime from the app's Settings |
| **Supabase** | PostgreSQL database (`eu-west-1` / Ireland) | Managed via [supabase.com](https://supabase.com) dashboard, not a browser URL | Free | Free project **pauses after 7 days with zero activity** (needs a manual "resume" click in the dashboard) and is capped at 500MB storage / limited compute. For no pausing + real capacity + daily backups: **Pro plan, from $25/mo** |
| **Resend** | Sends registration OTP emails, from a **verified sending domain** (`agizanyumbani.com`) — real delivery to any recipient, not just the account owner's own inbox | Managed via [resend.com](https://resend.com) dashboard | Free | Capped at 3,000 emails/month, 100/day — plenty until real volume. Paid tiers scale from there |
| **Namecheap** | Domain registrar for `agizanyumbani.com` — DNS is delegated to DigitalOcean's nameservers, so all DNS records (including Resend's DKIM/SPF/DMARC) are managed in DigitalOcean's Networking → Domains panel, not here | ~$11/year (paid once at registration) | Only at renewal, annually |
| **GitHub** | Source code (`gatxn/Agiza-Nyumbani`) — DigitalOcean auto-deploys both components on every push to `main` | Free | Not a concern at this project's scale |
| **Google Cloud Console** | "Continue with Google" sign-in (OAuth 2.0 client ID) — optional, see [Google Sign-In](#-google-sign-in-optional) below | Free | Not a paid product — no upgrade path relevant here |
| **AzamPay** | Real mobile-money payments (M-Pesa, Mixx by Yas / Tigo Pesa, Airtel Money, HaloPesa, AzamPesa) — see [Payments (AzamPay)](#-payments-azampay) below. `PAYMENT_PROVIDER=sandbox` is a local-development fake that marks every order paid with no real charge and must never be used on the live site | Per-transaction fees set by AzamPay's contract (ask them for the current schedule) | Needs AzamPay production credentials after KYC approval |

The only remaining free-tier gotcha is Supabase's 7-day inactivity pause —
not a practical concern once the site has real ongoing traffic, since that
alone keeps the database from ever going idle.

**Where secrets live** (never in this repo — set directly in each platform's
dashboard):
- DigitalOcean → `agiza-nyumbani` app → **Settings → App Spec**: `DATABASE_URL`, `COOKIE_SECRET`, `RESEND_API_KEY`, `AZAMPAY_APP_NAME`, `AZAMPAY_CLIENT_ID`, `AZAMPAY_CLIENT_SECRET`, `AZAMPAY_API_KEY`, `AZAMPAY_CALLBACK_PASSWORD` (stored encrypted, `.do/app.yaml` only ever contains empty placeholders for these — see the comments in that file)
- Supabase → **Project Settings** → **Database**: the database password itself (rotate it here if it's ever exposed)
- Resend → **API Keys**: rotate/revoke the key there if it's ever exposed

---

## 💳 Payments (AzamPay)

Online payment is **mobile money through AzamPay**; cash on delivery stays
available (set `CASH_ON_DELIVERY_ENABLED=0` to remove it).

**How a payment works** (`server/payments.py`, `server/payment_flow.py`,
`server/routers/checkout.py`, `server/routers/payments.py`):

1. The customer picks a network and enters the phone number to pay with. One
   checkout, even with several vendors, is **one** payment.
2. The orders are created *awaiting payment* (stock is reserved) and AzamPay
   sends a payment prompt to the phone. Nothing is shown to vendors or drivers
   yet.
3. The customer approves on their phone. AzamPay then calls
   `POST /api/payments/azampay/callback`. That callback is the **only** thing
   that can mark an order paid. It is accepted only when its RSA signature
   verifies against AzamPay's public key (or the optional callback password
   matches), it matches a payment we created, and the amount is exactly what we
   asked for. Duplicate callbacks change nothing.
4. On success the vendor is notified and the delivery is created and
   dispatched. If the payment is declined, cancelled, or not completed within
   `PAYMENT_INTENT_TTL_MINUTES` (default 15), the orders are cancelled, the stock
   goes back, and the items return to the customer's cart.
5. If a payment arrives *after* its orders were cancelled, the money is recorded
   and every admin gets a "Payment received for cancelled order" notification
   so it can be refunded.

Checkout fails closed: with `PAYMENT_PROVIDER=azampay` and missing credentials,
online checkout returns "temporarily unavailable". It never falls back to the
fake sandbox.

**Environment variables** (see `.env.example`): `PAYMENT_PROVIDER=azampay`,
`AZAMPAY_ENV` (`sandbox` or `production`), `AZAMPAY_APP_NAME`,
`AZAMPAY_CLIENT_ID`, `AZAMPAY_CLIENT_SECRET`, optional `AZAMPAY_API_KEY`,
`AZAMPAY_CALLBACK_PASSWORD`, `PUBLIC_BASE_URL`. The AzamPay hosts default from
`AZAMPAY_ENV` and can be overridden with `AZAMPAY_AUTH_URL` /
`AZAMPAY_CHECKOUT_URL`.

**Go-live checklist**
1. Test against AzamPay's sandbox first (`AZAMPAY_ENV=sandbox` with the sandbox credentials).
2. Complete KYC with AzamPay. They issue the production credentials and the
   production callback URL registration.
3. Register `https://<your-domain>/api/payments/azampay/callback` with AzamPay.
4. Confirm with AzamPay: the production auth/checkout URLs, which fields their
   callback signs (the docs describe two formats; set
   `AZAMPAY_ALLOW_SHORT_SIGNATURE=1` only if they confirm the short one),
   whether an `X-API-Key` is required, fees, and settlement time.
5. Put the production secrets in DigitalOcean (Settings -> App Spec / Environment
   Variables) and set `AZAMPAY_ENV=production`.
6. Make **one small real payment** (e.g. TZS 1,000) end to end and confirm the
   order flips to paid, the vendor is notified, and the money reaches your
   AzamPay account.

**Tests:** `python tests/test_azampay_unit.py` (no database, no network) and
`python tests/test_azampay_flow.py` (full payment lifecycle against the real
app in a private throwaway database schema that it creates and drops itself).
The AzamPay HTTP API itself is replaced by a fake in these tests, so a real
sandbox payment is still the final check before going live.

---

## ✉️ Email OTP Verification

New registrations require verifying a 6-digit code emailed to the address
they signed up with before the account can be used — `POST /api/auth/register`
creates the account (`is_verified = 0`) and sends the code, but does **not**
start a session; `POST /api/auth/verify-otp` checks the code and only then
logs them in. Logging in against an unverified account is blocked with a
clear error until they complete (or resend) verification. Codes expire after
10 minutes, allow 5 incorrect attempts before requiring a fresh one, and
resends are rate-limited to once per 60 seconds — all configurable via
`OTP_TTL_SECONDS` / `OTP_MAX_ATTEMPTS` / `OTP_RESEND_COOLDOWN_SECONDS`.

Google Sign-In accounts skip this entirely — Google has already verified
that email, so those are marked verified immediately. The four seeded demo
accounts are also pre-verified.

Without `RESEND_API_KEY` configured, the code is written to the server log
instead of emailed — useful for local dev, but the deployed instance always
has a real key set so real users actually receive their code.

---

## 🌐 Google Sign-In (Optional)

"Continue with Google" is available on the Sign In page. It uses Google Identity
Services (OAuth 2.0 / OpenID Connect). The browser only receives Google's ID
token and posts it to `POST /api/auth/google`; the **server** verifies it in
[server/routers/auth.py](server/routers/auth.py) with PyJWT (RS256 signature
checked against Google's published keys, plus audience, issuer, expiry and
email-verified) before any account is created, linked or signed in.

To enable it:

1. Create an OAuth client ID at the [Google Cloud Console](https://console.cloud.google.com/apis/credentials):
   - Application type: **Web application**
   - **Authorized JavaScript origins:** add `http://127.0.0.1:5500` (and your production origin).
   - **Authorized redirect URIs:** not required for this popup flow.
2. Copy `.env.example` to `.env` and set your client id:
   ```bash
   cp .env.example .env   # then edit .env
   ```
   ```
   GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   ```
3. Restart the server (`python -m server.main`). The backend exposes only the
   **public** client id to the frontend via `GET /api/config`. The client
   **secret** (if ever used for a server-side token endpoint) must stay in
   `.env` and is never served to the browser. `.env` is git-ignored — never
   commit secrets.
4. If no `GOOGLE_CLIENT_ID` is configured, the Google button is hidden and
   email/password sign-in works as before.

### Security model
- Google users are always created with `role = USER`. Admin access can never be
  obtained via Google.
- New Google accounts store only: `google_id` (the unique Google account
  identifier), verified email, name, and profile picture. No Google passwords or
  OAuth tokens are stored.
- If a Google email matches an existing account, the Google identity is linked
  to that account and the user is signed in. This relies on Google having
  verified the email address (tokens with `email_verified = false` are
  refused).
- Sessions are server-side: the server sets an HttpOnly session cookie; nothing
  about the session is kept in browser storage.

---

## 📄 Licence

The original code is released under the [MIT Licence](LICENSE). Reused
components keep their own licences, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The photographs in `images/`
are not covered by the MIT licence.
