# Agiza Nyumbani - Multi-Vendor Marketplace Frontend

A modern, responsive, and high-performance frontend for the **Multi-Vendor Marketplace Platform**, built with Vanilla CSS & Modern ES6 JavaScript.

---

## 🌟 Key Capabilities & Feature Matrix

### 🛒 1. Customer Experience
- **Live Search & Auto-Suggest**: Instant autocomplete by listing title, description, vendor name, and category with keyboard navigation.
- **Dynamic Category & Multi-Criteria Filtering**: Filter by listing type (Goods vs Services), price range slider, star rating, stock availability, and verified vendors.
- **Sorting & View Toggle**: Sort by Relevance, Price (Asc/Desc), Rating, and Popularity; switch between Grid and List layouts.
- **Product Details & Interactive Magnifier**: High-res multi-image gallery with thumbnail switcher and hover zoom lens, full specifications table, and verified vendor profile.
- **Customer Reviews & Distribution**: 5-star rating progress bars and verified review submission form.
- **Interactive Service Booking Wizard**: Multi-step calendar, available time slot selector, special notes input, and instant confirmation reference.
- **Slide-Over Cart & Multi-Step Checkout**: Quantity stepper, coupon codes (`SAVE10`, `SAVE15`), address form, payment method selector (Card, Wallet, COD), and printable tax invoice receipt modal.
- **Customer Portal**: Profile editor, live order tracking timeline (`Placed` → `Processing` → `Shipped` → `Delivered`), appointment manager, and order cancellation.

### 🏪 2. Vendor Portal
- **KPI Performance Bar**: Gross Revenue ($), Total Orders, Scheduled Bookings, and Low Stock alerts.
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

---

## 🔑 Authentication & Demo Accounts

Sign in through the **unified Sign In form** (email/username + password, or *Continue with Google*). Account type is determined securely by the trusted user store — there is no role selector.

| Role | Email / Username | Password |
| ---- | ---------------- | -------- |
| Customer (Elena Vance) | `elena@example.com` | `Elena@Agiza2026` |
| Approved Vendor (Apex Tech) | `contact@apextech.com` | `Apex@Agiza2026` |
| Pending Vendor (Zenith Spa) | `hello@zenithwellness.com` | `Zenith@Agiza2026` |
| Administrator (Gatxn) | `Admin/Gatxn` | `Admin@123` |

Once signed in, a normal `USER` account can switch between **Customer** and **Vendor** modes from the User Hub.

---

## 🚀 Running Locally

1. Install Python dependencies:
   ```bash
   pip install -r requirements.txt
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
5. Open your browser at **`http://127.0.0.1:5500/index.html`** (API docs at `http://127.0.0.1:5500/api/docs`).

> Note: `run.py` is a static-file-only server (no backend API). Use `python -m server.main` for the complete marketplace.

### Deploying for production / at scale

See [Dockerfile](Dockerfile), [render.yaml](render.yaml), [netlify.toml](netlify.toml),
and [_redirects](_redirects) — the backend runs as a container (any host that
runs containers works; a ready-made Render Blueprint is included) with
`DATABASE_URL` pointing at a managed Postgres, and the static frontend (on
Netlify) proxies `/api/*` and `/images/*` to it so the browser only ever sees
one origin. Because the database is no longer a local SQLite file, the backend
container can safely run as multiple replicas behind a load balancer —
Render's **Scaling** tab on the service (or your host's equivalent) is the
actual scaling knob.

---

## ☁️ Live Deployment & Infrastructure

This project is deployed across four platforms. **All are currently on free
tiers — nothing is being paid for today** — but each free tier has a
real-world catch worth knowing about before this handles real traffic.

| Platform | Role | URL | Cost today | What triggers a paid upgrade |
| --- | --- | --- | --- | --- |
| **Netlify** | Static frontend (this repo's `index.html` / `static/`) + proxies `/api/*` and `/images/*` to the backend | `https://agizanyumbani.netlify.app` | Free | Only at real scale (high traffic / team features) — Pro tier from ~$19/mo |
| **Render** | Backend API (`agiza-nyumbani-api`, Frankfurt region) — runs the Docker container from this repo | `https://agiza-nyumbani-api.onrender.com` | Free | Free instance **sleeps after 15 min idle** (next request waits ~30-60s to wake it) and is capped at 512MB RAM / shared CPU. For always-on with no cold starts: **Starter plan, $7/mo** |
| **Supabase** | PostgreSQL database (`eu-west-1` / Ireland) | Managed via [supabase.com](https://supabase.com) dashboard, not a browser URL | Free | Free project **pauses after 7 days with zero activity** (needs a manual "resume" click in the dashboard) and is capped at 500MB storage / limited compute. For no pausing + real capacity + daily backups: **Pro plan, from $25/mo** |
| **Resend** | Sends the registration OTP verification emails | Managed via [resend.com](https://resend.com) dashboard | Free | Capped at 3,000 emails/month, 100/day — plenty until real volume. Paid tiers scale from there |
| **GitHub** | Source code (`gatxn/Agiza-Nyumbani`) — Netlify and Render both auto-deploy from pushes to `main` | `https://github.com/gatxn/Agiza-Nyumbani` | Free | Not a concern at this project's scale |

**Realistic minimum to remove both free-tier gotchas (sleeping + pausing) and
be genuinely production-ready: ~$32/month** (Render Starter $7 + Supabase Pro
$25). Not required to keep the site working today — only relevant once this
needs to reliably serve real visitors without a wake-up delay.

**Where secrets live** (never in this repo — set directly in each platform's
dashboard):
- Render → `agiza-nyumbani-api` → **Environment** tab: `DATABASE_URL`, `COOKIE_SECRET`, `RESEND_API_KEY`
- Supabase → **Project Settings** → **Database**: the database password itself (rotate it here if it's ever exposed)
- Resend → **API Keys**: rotate/revoke the key there if it's ever exposed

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

Without `RESEND_API_KEY` configured, the code is printed to the server log
instead of emailed — useful for local dev, but the deployed instance always
has a real key set so real users actually receive their code.

---

## 🌐 Google Sign-In (Optional)

"Continue with Google" is available on the Sign In page. It uses Google Identity
Services (OAuth 2.0 / OpenID Connect). The returned Google ID token is verified
cryptographically in `auth.js` (RS256 signature checked against Google's JWKS,
plus audience/issuer/expiry/email-verified validation) before any account is
created, linked, or signed in.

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
- If a Google email matches an existing email/password account, the account is
  **not** merged silently. The user must prove ownership by entering the
  existing account's password before the Google identity is linked.
- Note: this project stores its user/session state in the browser (localStorage)
  as part of its static SPA architecture. For a fully server-backed deployment,
  forward the ID token to a backend endpoint and re-verify it there before
  issuing server sessions.
