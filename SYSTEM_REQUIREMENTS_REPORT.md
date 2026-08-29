# SYSTEM REQUIREMENTS REPORT FOR SOFTWARE FUNCTIONAL AND SECURITY TESTING

**System under test:** Agiza Nyumbani Multi-Vendor Marketplace
**Version/Revision:** Current working tree (FastAPI + SQLite backend, vanilla-JS SPA)
**Date of analysis:** 2026-08-19
**Prepared by:** Systems Analyst / Requirements & QA Engineering review (code-derived)
**Basis:** Full source-code analysis of the frontend, backend, database schema, seed data, API routers, security helpers, configuration, and the 33-check integration test harness (`tests/test_integration.py`).

> **Document scope.** This report is a requirements baseline derived from the *actual* implemented system. Every requirement is traceable to a real component, endpoint, screen, or rule. No functionality is invented; gaps are reported explicitly (Section 22). It is intended as the foundation for functional, security, performance, usability, and compatibility test-case design.

---

## TABLE OF CONTENTS

1. System Overview
2. User Roles and Access Levels (Role × Function Matrix)
3. Functional Requirements (FR)
4. Detailed Module Requirements
5. User Workflows
6. Non-Functional Requirements (NFR)
7. Security Requirements (SEC)
8. OWASP-Based Security Requirements
9. Database Requirements (DB)
10. API Requirements (API)
11. UI Requirements (UI)
12. Error Handling Requirements (ERR)
13. Business Rules (BR)
14. Requirements Traceability Matrix (RTM)
15. Testability Requirements
16. Security Testing Requirement Matrix
17. Functional Testing Requirement Matrix
18. Edge Case Requirements
19. Requirement Prioritization
20. Requirement Quality Review
21. System Gaps and Recommendations
22. Final Requirements Catalog
23. Final Testing Readiness Assessment

---

# 1. SYSTEM OVERVIEW

## 1.1 System identity

| Attribute | Value |
| --- | --- |
| System name | **Agiza Nyumbani Multi-Vendor Marketplace** |
| Purpose | A full-stack online marketplace where customers buy physical products and book local services from vetted vendors, with an administrator who verifies vendor applications, manages users/categories, and reviews platform revenue/payments. |
| Currency | TZS (Tanzanian Shilling) |
| Languages | English and Swahili (client-side i18n, runtime-switchable) |

## 1.2 Problem being solved

Vendors in the local market need a compliant storefront to sell goods and services and to be vetted (legal permit verification) before they can list. Customers need a single place to browse only *approved* vendors' catalogs, buy products via a multi-vendor cart with tax/shipping/promo rules, and book appointments that are confirmed by the vendor (never auto-confirmed). The platform owner (administrator) needs oversight of vendor applications, users, categories, the payment ledger, and revenue. The system was built to be **server-authoritative**: authorization and business rules are enforced on the backend, and the frontend never persists domain data to the browser.

## 1.3 System objectives

- Provide secure registration, login (email/username), logout, and optional Google Sign-In.
- Allow only **approved, active vendors** to be publicly visible and sellable.
- Support dual commerce models in one catalog: physical products (cart + checkout) and services (bookings).
- Enforce TZS pricing, 5% tax, free-shipping-threshold and flat shipping per vendor suborder, and promotional codes (SAVE10 / SAVE15).
- Enforce a vendor approval lifecycle: Apply → PENDING → APPROVED/REJECTED/SUSPENDED.
- Record every order/payment in a server-side ledger; expose revenue to admin and per-vendor KPIs.
- Notify relevant parties (vendor gets order/booking notifications; customer gets status-change notifications; admin gets application notifications) — in-app only (no email/SMS).
- Provide a tested, documented, deployment-ready backend (FastAPI + SQLite) that also serves the SPA.

## 1.4 Target users

- Anonymous visitors (browse).
- Registered customers (buy + book).
- Vendor applicants and approved vendors (sell + manage).
- Platform administrator (governance).

## 1.5 User roles (server-side model)

The authorization model is **two orthogonal axes** stored on the `users` table:

1. **Role** — `USER` (default) or `ADMIN`. No intermediate roles (no Manager/Staff) exist.
2. **Vendor status** — `NOT_VENDOR`, `PENDING`, `APPROVED`, `REJECTED`, `SUSPENDED` (only meaningful for `USER` accounts).

The frontend additionally distinguishes the **Guest** (unauthenticated) state. Full detail in Section 2.

## 1.6 Major components and communication

```
Browser (vanilla-JS SPA: static/index.html + static/js/*)
        │  same-origin HTTP (JSON API + static assets)
        ▼
FastAPI application (server/main.py)
  ├── Middleware: CORS, security headers, SPA fallback, dotfile blocking
  ├── Routers: config, auth, bootstrap, catalog, cart, checkout, orders,
  │           bookings, vendor, admin, notifications
  │         └─ Dependencies: security.py (get_current_user / require_admin /
  │                          require_approved_vendor / login lockout)
  ├── Pydantic schemas (server/schemas.py) — server-side input validation
  ├── Payments (server/payments.py) — gateway abstraction (sandbox now)
  └── SQLite persistence (server/db.py) — schema, seed, connection helpers
              ▼
        marketplace.db (SQLite, WAL mode, foreign keys ON)
```

- **Session mechanism:** DB-backed sessions in the `sessions` table; the browser holds only an opaque random token in the `agiza_session` cookie (`HttpOnly`, `SameSite=Lax`). No tokens are stored in localStorage.
- **Client→server:** the SPA calls `/api/*` endpoints with `credentials: 'same-origin'`; JSON bodies validated by Pydantic on the server.
- **Server→DB:** connection-per-request via FastAPI `Depends(get_db)`; parameterized SQL throughout; WAL journal mode; `busy_timeout=30s`.
- **External services:**
  - Google Identity Services (GIS) — client-side popup; ID token **verified server-side** (JWKS/RS256) at `POST /api/auth/google`.
  - Payment gateway — only the built-in **sandbox** provider is wired. A real provider requires `.env` credentials and currently raises "provider not configured" (no silent fake payments).
  - No email/SMS provider; notifications are in-app only.

## 1.7 Main technologies

| Layer | Technology |
| --- | --- |
| Frontend | Vanilla JavaScript ES modules (no framework, no build step), CSS custom properties, `index.html` SPA shell |
| Backend | Python 3.14, FastAPI 0.141.1, Uvicorn 0.52.3 |
| API schema | Pydantic 2 (pydantic 2.13.4) |
| Database | SQLite 3 (WAL, foreign keys enforced) |
| Auth | PBKDF2-HMAC-SHA256 (150,000 iterations), DB sessions, HttpOnly cookie |
| Optional deps | PyJWT (server-side Google token verify), python-dotenv |
| Tests | Plain-Python integration harness `tests/test_integration.py` (33 checks) |

## 1.8 Deployment environment

- Local/dev: `python -m server.main` → `http://127.0.0.1:5500` (Auto-docs at `/api/docs`). `run.py` exists as a static-only fallback (no API) and is **not** the production launch path.
- Config via environment / `.env` (never committed): `PORT`, `DATABASE_PATH`, `COOKIE_SECURE`, `CORS_ORIGINS`, `FREE_SHIPPING_THRESHOLD`, `SHIPPING_FEE`, `TAX_RATE`, `GOOGLE_CLIENT_ID/SECRET`, `PAYMENT_*`, `SESSION_TTL_SECONDS`, `REMEMBER_TTL_SECONDS`, `MAX_FAILED_ATTEMPTS`, `LOCKOUT_SECONDS`.
- First boot seeds demo data only when the DB is empty (`seed()` in `db.py`).

---

# 2. USER ROLES AND ACCESS LEVELS

## 2.1 Roles

| Role / State | Description | Responsibilities / capabilities |
| --- | --- | --- |
| **Guest** (unauthenticated) | Visitor with no session | Browse landing, catalog, categories, search, product/service detail; cannot add to cart, book, review, or access any portal. |
| **Customer** (`USER`, `vendor_status=NOT_VENDOR`, active) | Registered buyer | Full browse; add/update/remove cart; checkout (multi-vendor, tax/shipping/promo); view/cancel own orders; create/cancel own bookings; submit product reviews; update own profile; switch hub mode to customer; apply as a vendor. |
| **Vendor Applicant** (`USER`, `NOT_VENDOR` or `REJECTED`) | Wants to sell | Everything a Customer can do; additionally can submit/re-submit a vendor application (business info + bank details + hours + legal permit reference). |
| **Pending Vendor** (`USER`, `PENDING`) | Application under review | Customer capabilities only; sees "under review" status; cannot manage catalog; cannot see or use vendor hub. |
| **Approved Vendor** (`USER`, `APPROVED`) | Verified seller | Customer capabilities **plus** vendor hub: create/update/delete own listings, bulk CSV import, CSV export, confirm/decline/reschedule bookings, set order status (processing/shipped/delivered/cancelled→refund), update business settings (incl. bank details), view vendor KPIs (products, orders, revenue, pending counts, low stock). |
| **Suspended Vendor** (`USER`, `SUSPENDED`) | Temporarily blocked | Customer capabilities only; cannot use vendor hub; sees a suspension notice. |
| **Administrator** (`ADMIN`) | Platform owner | Admin portal: platform dashboard KPIs; approve/reject/suspend vendor applications (with feedback); view full vendor records; view payment ledger + revenue report; view/manage all users (activate/suspend, promote/demote role, set vendor status directly); manage categories (create/edit); view permit reference. |

## 2.2 Role vs Function Access Matrix

Legend: ✓ allowed · ✗ denied · ⛔ server returns 403 · — not applicable/not present

| Function | Guest | Customer | Vendor Applicant | Pending | Approved Vendor | Suspended | Admin |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Browse catalog / landing / search / detail | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Register / Login / Logout / Google | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Update own profile | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Add/update/remove cart items | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Checkout (order placement + payment) | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| View/cancel own orders | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create/cancel own bookings | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Submit product review | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Submit vendor application | ✗ | ✓ | ✓ | ✓(only if re-applying is allowed by status) | ✓(no—already approved) | ✗ | ✗ |
| Vendor hub (listings CRUD, import, bookings mgmt, order status, stats) | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ |
| Approve/reject/suspend vendor | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ |
| View payment ledger / revenue | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ |
| View/manage all users | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ |
| Manage categories | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ |
| View admin dashboard KPIs | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ |
| Access `/api/admin/*` | ⛔ 401 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ✓ |
| Access `/api/vendor/*` (approved-only endpoints) | ⛔ 401 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ✓ | ⛔ 403 | ✗ (vendor-only) |
| Access another user's orders/bookings | ✗ | ⛔ 403 | ⛔ 403 | ⛔ 403 | ⛔ 403 (own only via `/vendor/orders`) | ⛔ 403 | ✓ (via admin endpoints) |

Notes:
- `require_approved_vendor` protects most `/api/vendor/*` endpoints; a few (`apply`, `application`) are open to any authenticated user.
- Admin endpoints are protected by `require_admin` (role must be `ADMIN`); vendor endpoints by vendor status; order/booking detail/cancel endpoints scope to the caller.

## 2.3 Accessible modules and data per role

| Role | Modules | Data scope |
| --- | --- | --- |
| Guest | Landing, catalog, search, product/service detail | Public catalog: only approved, active vendors' **active** products/services; categories; vendors' public business info + rating; product reviews. |
| Customer | Account hub (customer portal: orders, bookings, profile) | Own orders/bookings/notifications/cart only; own profile. |
| Approved Vendor | Vendor hub (catalog, bookings, orders, settings) | Own listings, own bookings, own orders, own stats, own profile (incl. bank fields). |
| Admin | Admin portal (vendors, payments, users, categories) | All users, all vendors (full records incl. bank details), payment ledger, revenue, categories. |

---

# 3. FUNCTIONAL REQUIREMENTS

Each requirement lists: ID, name, description, actor, preconditions, trigger, main process, expected behavior, postconditions, input, output, business rules, dependencies, priority, security considerations, testability.

Priority legend: **C**=Critical, **H**=High, **M**=Medium, **L**=Low. Testability: T=Testable, PT=Partially Testable, NT=Not Testable.

### FR-001 — Guest browsing (public catalog)
- **Description:** Anonymous visitors can view the landing page, category taxonomy, product/service catalog, search results, and product/service details.
- **Actor:** Guest.
- **Preconditions:** Server running; DB seeded.
- **Trigger:** Visit `/` or `/products`, `/categories/:slug`, `/search?q=…`, `/products/:id`.
- **Main process:** SPA boots → `GET /api/bootstrap` → store hydrated with `categories`, `vendors` (approved only), `products` (approved vendors, active only), `config`. Views render from store.
- **Expected behavior:** Catalog contains only products whose vendor is APPROVED and status `active`; the viewer's own products are included only if the viewer is that vendor.
- **Postconditions:** Public data visible; no user state persisted.
- **Input:** none.
- **Output:** Rendered HTML views; bootstrap payload.
- **Business rules:** BR-003 (approved-vendor gating).
- **Dependencies:** bootstrap/catalog endpoints; store hydration.
- **Priority:** C. **Security:** No auth required; endpoints return anonymous view. **Testability:** T.

### FR-002 — Registration
- **Description:** A new user can create an account with full name, email, username, password (min 8 chars), phone. A session is created immediately.
- **Actor:** Guest.
- **Preconditions:** No existing account with the same email or username.
- **Trigger:** Submit sign-up form (`/signup`).
- **Main process:** Client validates (email format, password ≥8, passwords match, username not `admin*`) → `POST /api/auth/register` → server validates via Pydantic, rejects duplicates (409), hashes password (PBKDF2 150k), inserts user (`role=USER`, `is_verified=1`, `is_active=1`, `current_mode=CUSTOMER`), creates session, sets cookie → returns `{user}` → client stores `currentUser`/`session` in memory and navigates to `/account`.
- **Postconditions:** New user row; active session; user redirected to `/account`.
- **Input:** `first_name, last_name, username, email, password, phone`.
- **Output:** `{user}` payload (public user incl. vendor_status).
- **Business rules:** BR-004 (username constraints), BR-005 (password policy), BR-006 (email uniqueness).
- **Dependencies:** FR-003, FR-004.
- **Priority:** C. **Security:** SEC-001 (hashing), SEC-009 (input validation), SEC-019 (no reserved admin usernames — client-side only today, see Gaps). **Testability:** T.

### FR-003 — Login
- **Description:** Registered users authenticate with email **or** username + password (+ optional remember-me).
- **Actor:** Guest, all roles.
- **Preconditions:** Account exists and is active.
- **Trigger:** Submit sign-in form (`/signin`).
- **Main process:** `POST /api/auth/login` → lockout check → user lookup by email/username → password verify (`hmac.compare_digest`) → inactive account → 403 → clear failures → create session (TTL 2h, or 7 days if remember) → set cookie → return `{user}` → redirect (admin → `/admin`, else `/account`).
- **Postconditions:** Session row created; cookie set; client memory updated.
- **Input:** `email_or_username, password, remember`.
- **Output:** `{user}`; error statuses 401/403/429.
- **Business rules:** BR-007 (lockout), BR-008 (TTL).
- **Dependencies:** FR-004, FR-007.
- **Priority:** C. **Security:** SEC-004 (lockout), SEC-003 (timing-safe verify), SEC-006 (session). **Testability:** T.

### FR-004 — Logout
- **Description:** Logging out deletes the session server-side and clears the cookie.
- **Actor:** All authenticated roles.
- **Trigger:** "Sign Out" action.
- **Main process:** `POST /api/auth/logout` (works even without valid session) → delete session row → delete cookie → client clears `currentUser`/`session`/cart → navigate to `/`.
- **Postconditions:** Server session invalidated; cookie cleared.
- **Priority:** C. **Security:** SEC-007 (invalidation). **Testability:** T.

### FR-005 — Google Sign-In
- **Description:** Users can sign in/create accounts with Google (popup flow). Server verifies the ID token.
- **Actor:** Guest, all roles.
- **Preconditions:** `GOOGLE_CLIENT_ID` configured; GIS script loads; PyJWT available; network to Google.
- **Main process:** Google popup returns credential → client forwards raw ID token to `POST /api/auth/google` → server fetches JWKS, verifies `kid`, RS256 signature, audience = client id, issuer, `email_verified` → finds or creates user (`auth_provider=GOOGLE`, `role=USER`, `is_verified=1`) → creates session → returns `{user}`.
- **Postconditions:** User created or linked; session active.
- **Input:** `credential` (JWT).
- **Output:** `{user}`.
- **Business rules:** BR-009 (verified email only), BR-010 (Google users always USER; never ADMIN).
- **Priority:** H. **Security:** SEC-012 (server-side token verification), SEC-010 (failure → 401; unconfigured → 503). **Testability:** T (with real Google creds) / PT (without creds: 503 path).

### FR-006 — Session restore (boot)
- **Description:** On boot, the SPA restores the user from the server bootstrap payload (no `/me` call at boot).
- **Actor:** Any returning user with a valid cookie.
- **Preconditions:** Valid unexpired `agiza_session` cookie.
- **Main process:** `GET /api/bootstrap` → optional session lookup → includes `user` + cart + unread count → `store.hydrate`.
- **Postconditions:** `currentUser`/`session`/cart populated in memory.
- **Priority:** H. **Security:** SEC-006, SEC-007. **Testability:** T.

### FR-007 — Update own profile
- **Description:** A signed-in user updates name, phone, address, city, state, country, postal code, profile image, current_mode.
- **Actor:** All authenticated roles.
- **Trigger:** Customer portal "Save Profile".
- **Main process:** `PATCH /api/auth/profile` → merge provided fields → update row → return updated `{user}`.
- **Postconditions:** Profile row updated.
- **Input:** subset of `ProfileUpdateIn`.
- **Business rules:** BR-011 (`current_mode` only `CUSTOMER`/`VENDOR`; vendor mode only for approved vendors at the UI layer).
- **Priority:** H. **Testability:** T.

### FR-008 — Catalog browsing with filters and sorting (client-side)
- **Description:** `/products` supports grid/list view, search, category, type (product/service), price range, rating, in-stock-only, vendor filter, and sort (relevance/popular/rating/price).
- **Actor:** Guest + all roles.
- **Trigger:** Any filter/sort change.
- **Main process:** Client-side filtering of the hydrated store list (`filterAndSortProducts`). No server call per filter.
- **Output:** Filtered grid.
- **Dependencies:** FR-001 hydration.
- **Priority:** H. **Testability:** T.

### FR-009 — Product/service detail
- **Description:** Detail modal with gallery, specs, reviews, similar products, vendor card, price, and actions (Add to Cart for products; Book Now for services).
- **Actor:** Guest + all roles.
- **Trigger:** Open `/products/:id`.
- **Main process:** `GET /api/catalog/products/{id}` → render.
- **Priority:** H. **Testability:** T.

### FR-010 — Product search (server)
- **Description:** `GET /api/catalog/search?q=&category=&type=` returns approved-vendor active products matching name/description/category.
- **Priority:** M. **Testability:** T.

### FR-011 — Cart add/update/remove/clear
- **Description:** Authenticated users manage a server cart. Quantity clamp 1–99; stock enforced; 0 removes.
- **Actor:** Customer + all authenticated (incl. vendors as buyers).
- **Preconditions:** Logged in.
- **Trigger:** Cart drawer actions.
- **Main process:** `POST /api/cart/items` (merge or insert), `PATCH /api/cart/items/{id}` (0 deletes), `DELETE /api/cart/items/{id}`, `DELETE /api/cart` → returns server summary.
- **Business rules:** BR-012 (approved-vendor items only), BR-013 (stock checks incl. merged qty), BR-014 (qty 1–99).
- **Priority:** C. **Testability:** T.

### FR-012 — Checkout summary (server totals)
- **Description:** `GET /api/checkout/summary?promo_code=` returns authoritative subtotal, tax, shipping, discount, total, and per-vendor split.
- **Actor:** Authenticated users.
- **Business rules:** BR-001 (tax 5%), BR-002 (shipping threshold/fee per vendor suborder), BR-015 (promo).
- **Priority:** C. **Testability:** T.

### FR-013 — Place order (multi-vendor checkout + payment + notifications)
- **Description:** `POST /api/checkout` validates stock, splits by vendor, creates orders/order items, decrements stock for products, charges gateway, records payment, notifies each vendor, clears purchased cart items, optionally saves address.
- **Actor:** Authenticated users.
- **Preconditions:** Non-empty cart; valid shipping recipient/street/city; enough stock.
- **Main process:** As described in §5 workflow WF-003.
- **Postconditions:** Orders + payments + notifications rows; stock decremented; cart items removed.
- **Business rules:** BR-001, BR-002, BR-013, BR-015, BR-016 (sandbox labeled), BR-017 (refund ledger rule).
- **Priority:** C. **Security:** SEC-014 (authorization), SEC-020 (server-authoritative totals). **Testability:** T.

### FR-014 — View own orders & order detail
- **Description:** `GET /api/orders` (own), `GET /api/orders/{id}` (own only; 403 otherwise).
- **Priority:** H. **Testability:** T.

### FR-015 — Customer cancel order
- **Description:** `POST /api/orders/{id}/cancel` allowed only for own, non-delivered/cancelled, **unpaid** orders; restores stock.
- **Priority:** H. **Business rules:** BR-018 (paid orders not cancellable by customer), BR-019 (stock restore). **Testability:** T.

### FR-016 — Create booking (service appointment)
- **Description:** `POST /api/bookings` creates a booking always in `pending` (never auto-confirmed); validates service type, approved vendor, time slot availability; notifies vendor.
- **Actor:** Authenticated users.
- **Business rules:** BR-020 (pending), BR-021 (slot validation), BR-022 (payment_option recorded but not charged).
- **Priority:** C. **Testability:** T.

### FR-017 — View / cancel own bookings
- **Description:** `GET /api/bookings` (own); `POST /api/bookings/{id}/cancel` for own, not-already-cancelled bookings.
- **Priority:** H. **Testability:** T.

### FR-018 — Vendor: confirm/decline/cancel booking
- **Description:** `PATCH /api/vendor/bookings/{id}` — vendor sets `confirmed`/`declined`/`cancelled` on own bookings; decline requires a reason (default "Vendor unavailable"); a **paid** booking may not be declined (409); notifies customer.
- **Priority:** H. **Testability:** T.

### FR-019 — Vendor: reschedule booking
- **Description:** `POST /api/vendor/bookings/{id}/reschedule?new_date=&new_slot=` only for `pending`/`confirmed`; notifies customer.
- **Priority:** H. **Testability:** T.

### FR-020 — Vendor: order status update
- **Description:** `PATCH /api/vendor/orders/{id}` sets `processing|shipped|delivered|cancelled` on own orders; cancelling a paid order marks the payment refunded (ledger only); notifies customer; cancelled orders cannot be updated.
- **Priority:** H. **Testability:** T.

### FR-021 — Product reviews with verified badge
- **Description:** `POST /api/catalog/products/{id}/reviews` — authenticated, not the product owner, one per customer-product; `verified` if the reviewer has a paid, non-cancelled order containing the product; product rating recomputed; vendor reviews_count incremented.
- **Priority:** H. **Testability:** T.

### FR-022 — Vendor application
- **Description:** `POST /api/vendor/apply` submits business details, legal permit reference (string), bank details, and opening hours. Idempotent for approved/pending applicants; resets rejected applicants to PENDING; notifies admin (hardcoded `usr-4`).
- **Priority:** H. **Testability:** T.

### FR-023 — View own application status
- **Description:** `GET /api/vendor/application` returns `vendor_status` + full profile (incl. bank fields).
- **Priority:** M. **Testability:** T.

### FR-024 — Vendor profile get/update
- **Description:** `GET/PUT /api/vendor/profile` (approved vendors only) — update business info, hours, bank details.
- **Priority:** M. **Testability:** T.

### FR-025 — Vendor listing CRUD
- **Description:** `GET/POST/PUT/DELETE /api/vendor/products[/{id}]` — full listing management scoped to the vendor; delete also removes the product from all carts.
- **Priority:** C. **Testability:** T.

### FR-026 — Vendor bulk CSV import
- **Description:** `POST /api/vendor/products/import` (multipart) — header-driven CSV (`name`,`price` required), per-row coercion, category lookup, type/status normalization; returns created count.
- **Priority:** M. **Testability:** T.

### FR-027 — Vendor CSV export
- **Description:** Client-side export of the vendor's own listings to CSV (Blob download; no server endpoint).
- **Priority:** L. **Testability:** T.

### FR-028 — Vendor stats/dashboard
- **Description:** `GET /api/vendor/stats` — products count, orders count, revenue (paid, non-cancelled), pendingOrders, pendingBookings, lowStock (≤5).
- **Priority:** H. **Testability:** T.

### FR-029 — Admin dashboard
- **Description:** `GET /api/admin/dashboard` — users, vendors (approved), pendingVendors, products, orders (non-cancelled), revenue (paid, non-cancelled), lowStock.
- **Priority:** H. **Testability:** T.

### FR-030 — Admin vendor review
- **Description:** `POST /api/admin/vendors/{id}/review` with `approve|reject|suspend` (+feedback) → updates `users.vendor_status` + `vendor_profiles` (approval_status, legal_permit_status, approval_date, rejection_feedback) → notifies vendor.
- **Priority:** C. **Testability:** T.

### FR-031 — Admin user management
- **Description:** `GET /api/admin/users`, `PATCH /api/admin/users/{id}` (is_active, role, vendor_status). Cannot modify self.
- **Priority:** H. **Testability:** T.

### FR-032 — Admin payments & revenue
- **Description:** `GET /api/admin/payments` (last 500 ledger), `GET /api/admin/revenue` (last 14 days, orders only), `GET /api/admin/orders` (last 500).
- **Priority:** H. **Testability:** T.

### FR-033 — Admin category management
- **Description:** `GET/POST /api/admin/categories`, `PATCH /api/admin/categories/{id}` — create (duplicate slug 409) and edit.
- **Priority:** M. **Testability:** T.

### FR-034 — Notifications
- **Description:** `GET /api/notifications`, `GET /api/notifications/unread-count`, `PATCH /api/notifications/read`, `POST /api/notifications/mark-all-read`. In-app notifications created by: order placed, booking requested, vendor application, admin vendor review, booking status change, reschedule, order status change.
- **Priority:** M. **Testability:** T.

### FR-035 — Language switching (i18n en/sw)
- **Description:** Toggle between English and Swahili; persisted in `marketplace_ui_v1`.
- **Priority:** M. **Testability:** T.

### FR-036 — Theme switching (light/dark)
- **Description:** Manual dark mode toggle; persisted.
- **Priority:** L. **Testability:** T.

### FR-037 — Invoice/receipt modal
- **Description:** Printable receipt after checkout and from order history (client-side render from order data).
- **Priority:** M. **Testability:** T.

### FR-038 — Not-found / direct-URL SPA fallback
- **Description:** Unknown non-API paths and client routes serve the SPA shell; dotfile paths return 404.
- **Priority:** M. **Security:** SEC-023 (dotfile blocking). **Testability:** T.

---

# 4. DETAILED MODULE REQUIREMENTS

### 4.1 Authentication & Session module (`auth.py`, `security.py`, `auth-modal.js`, `auth.js`)
- **Purpose:** Registration, login, logout, Google OAuth, session lifecycle, profile update, lockout.
- **Users:** Guest, all roles.
- **Inputs:** Register/Login/Google/Profile forms.
- **Outputs:** `{user}` payload; session cookie.
- **Business rules:** BR-004…BR-011.
- **DB interactions:** `users`, `sessions`, `login_attempts`.
- **API interactions:** `/api/auth/*`.
- **Security requirements:** SEC-001…SEC-013, SEC-024.
- **Failure scenarios:** wrong creds (401), locked (429), inactive (403), unconfigured Google (503), invalid token (401).
- **Validation:** Pydantic `RegisterIn/LoginIn/GoogleAuthIn/ProfileUpdateIn`; client-side checks (email regex, password ≥8, match, reserved username).
- **Expected behavior:** Any failure must not create or corrupt sessions; lockout countdown returned in 429 detail.

### 4.2 Catalog & Search module (`catalog.py`, `bootstrap.py`, `storefront.js`, `landing.js`, `product-modal.js`)
- **Purpose:** Public browse, filter, search, detail, reviews.
- **Users:** Guest + all roles.
- **Inputs:** URL params, filters, review form.
- **Outputs:** Catalog payloads; rendered grids; review result.
- **Business rules:** BR-003, BR-012 (view only), BR-024 (reviews).
- **Security:** approved-vendor gating; own-product visibility for vendors; review ownership/one-per-product.
- **Validation:** `ReviewIn` (rating 1–5, comment ≤2000).
- **Failure scenarios:** product of non-approved vendor → 404 (hiding); own-product review → 403; duplicate review → 409.

### 4.3 Cart & Checkout module (`cart.py`, `checkout.py`, `cart-checkout.js`, `state.js`)
- **Purpose:** Cart management, totals computation, order placement, payments, receipts.
- **Users:** Authenticated (any role as buyer).
- **Inputs:** Cart actions; checkout address + payment method + promo.
- **Outputs:** Cart summaries; checkout totals; `{orders[], sandboxMode, gatewayNote}`.
- **Business rules:** BR-001, BR-002, BR-012…BR-017.
- **DB interactions:** `cart_items`, `orders`, `order_items`, `payments`, `products` (stock), `notifications`, `users` (address).
- **Security:** totals computed server-side; stock validated before mutation; per-request transaction with rollback.
- **Failure scenarios:** empty cart (400), unavailable product (400), out-of-stock (409), missing address (422), provider not configured (503).

### 4.4 Orders module (`orders.py`)
- **Purpose:** Customer order history, detail, cancellation.
- **Users:** Customer (+ self as vendor for own customer orders only).
- **Security:** ownership scoping; cancel guards (status + paid); stock restore.
- **Failure scenarios:** 404 / 403 / 409 (delivered/cancelled/paid).

### 4.5 Bookings module (`bookings.py`, `booking-modal.js`)
- **Purpose:** Service booking create/list/cancel.
- **Users:** Customer (create), any authenticated (list/cancel own).
- **Business rules:** BR-020…BR-023.
- **Security:** service-type validation; approved-vendor check; slot validation; ownership scoping.
- **Failure scenarios:** 404 (not a service/not found), 403 (vendor not approved), 422 (slot unavailable), 409 (already cancelled).

### 4.6 Vendor module (`vendor.py`, `vendor-portal.js`, `user-hub.js`)
- **Purpose:** Application, profile, listings CRUD, CSV import, bookings/orders management, stats.
- **Users:** Approved vendors (hub); any authenticated (apply/application).
- **Security:** `require_approved_vendor` on hub endpoints; ownership scoping on every resource.
- **Failure scenarios:** 401/403 (not approved), 404 (not own resource), 422 (CSV headers), 409 (paid booking decline; cancelled order update).
- **Validation:** `ProductIn`, `BookingStatusIn`, `OrderStatusIn`, `VendorApplicationIn`; CSV row coercion.

### 4.7 Admin module (`admin.py`, `admin-portal.js`)
- **Purpose:** Platform governance.
- **Users:** Admin only (`require_admin`).
- **Security:** 401 unauthenticated / 403 non-admin; self-modification blocked (400).
- **Failure scenarios:** 404 (unknown vendor/user/category), 422 (invalid decision), 409 (duplicate category slug).

### 4.8 Notifications module (`notifications.py`, app header bell)
- **Purpose:** In-app notification feed + unread badge.
- **Users:** All authenticated.
- **Security:** scoped to `user_id`; mark-read is user-scoped.
- **Failure scenarios:** malformed `ids` payload can 500 (see Gaps).

### 4.9 Configuration & i18n module (`config_router.py`, `config.py`, `i18n.js`)
- **Purpose:** Public config exposure; language switching; environment-driven settings.
- **Security:** only non-secret values exposed.

### 4.10 UI shell (`app.js`, `router.js`, `index.html`, CSS)
- **Purpose:** Routing, header/nav, guards, toasts, modals, cart drawer, theme.
- **Security:** client-side route guards (defense-in-depth only); server is authoritative.

---

# 5. USER WORKFLOWS

### WF-001 — Registration → first login
1. **Start:** Guest at `/signup`.
2. **Actor:** Guest.
3. **Preconditions:** Fresh DB or available email/username.
4. Client validates → `POST /api/auth/register`.
5. **System:** duplicate checks → hash → insert user → create session → cookie → 201 `{user}`.
6. **DB changes:** `users` INSERT; `sessions` INSERT.
7. **API:** `POST /api/auth/register`.
8. **Errors:** 409 duplicate email/username; 422 invalid fields.
9. **Alternative flow:** Google sign-in (FR-005).
10. **Failure flow:** client shows mapped toast; no session created.
11. **Security checks:** SEC-001, SEC-009, SEC-019.
12. **Final state:** `/account`; `currentUser` in memory.

### WF-002 — Browse → cart → checkout → receipt
1. **Start:** Guest/customer on landing or `/products`.
2. **Actor:** Customer (add-to-cart requires login).
3. **Preconditions:** Approved-vendor active product in stock.
4. Browse/filter → open detail → set qty → Add to Cart (`POST /api/cart/items`).
5. **System:** stock + vendor checks → summary returned.
6. Cart drawer → review → Proceed to Checkout → `GET /api/checkout/summary` (server totals; promo applied).
7. Enter shipping → select payment → review → Place Order → `POST /api/checkout`.
8. **System:** stock re-validated → per-vendor orders → stock decrement → gateway charge (sandbox) → payment ledger → vendor notifications → cart cleared → address saved (optional) → commit.
9. **DB changes:** `orders`, `order_items`, `payments`, `notifications` INSERT; `products` UPDATE (stock); `cart_items` DELETE; `users` UPDATE (address).
10. **Errors:** 400 empty cart/unavailable; 409 stock; 422 address; 503 provider.
11. **Alternative flow:** promo applied at review; failure → rollback + order-failed toast.
12. **Security checks:** auth required; server totals; ownership.
13. **Final state:** receipt modal; orders in history.

### WF-003 — Vendor application → admin review → approval
1. **Start:** Customer in `/account?hub=apply`.
2. **Actor:** Customer; later Admin.
3. **Preconditions:** `NOT_VENDOR` or `REJECTED`.
4. Submit application (`POST /api/vendor/apply`).
5. **System:** upsert profile (pending), `users.vendor_status=PENDING`, notify `usr-4`.
6. **DB changes:** `vendor_profiles` INSERT/UPDATE; `users` UPDATE; `notifications` INSERT.
7. Admin sees pending vendor → `POST /api/admin/vendors/{id}/review`.
8. **System:** approve → APPROVED/approved/Verified + approval_date; reject → REJECTED + feedback; suspend → SUSPENDED. Notify vendor.
9. **Errors:** 422 invalid decision; 404 unknown vendor.
10. **Alternative flow:** re-apply after rejection (status → PENDING again).
11. **Security checks:** `require_approved_vendor` for hub; `require_admin` for review.
12. **Final state:** Approved vendor gains vendor hub; pending user sees status screen.

### WF-004 — Service booking lifecycle
1. Customer opens service detail → Book Now → booking wizard (date/time → contact → confirm).
2. `POST /api/bookings` → status `pending` → vendor notified.
3. Vendor: confirm/decline/reschedule via `/api/vendor/bookings/{id}` or `/reschedule`.
4. Customer notified on each status change.
5. Customer may cancel own booking (no payment guard — see Gaps).
6. **Errors:** 422 slot unavailable; 409 paid booking decline; 404/403 ownership.
7. **Final state:** booking terminal state confirmed/declined/cancelled.

### WF-005 — Order fulfillment & refund
1. Vendor `PATCH /api/vendor/orders/{id}` → processing→shipped→delivered.
2. Cancellation of a paid order → `payments.status=refunded` (ledger).
3. Customer notified.
4. **Errors:** 404 (not own), 409 (cancelled orders).

### WF-006 — Customer order cancellation & stock restore
1. Customer `POST /api/orders/{id}/cancel`.
2. Guards: own order, status not delivered/cancelled, payment unpaid.
3. `orders.order_status=cancelled`; stock restored.
4. **Errors:** 403 / 409.

### WF-007 — Product review
1. Customer opens purchased product detail → writes review → `POST .../reviews`.
2. Guards: auth, not owner, one per product.
3. `verified` computed; product rating recomputed; vendor reviews_count incremented.
4. **Errors:** 403 own product; 409 duplicate.

### WF-008 — Admin governance (users, categories, payments)
1. Admin opens `/admin` → dashboard KPIs → tabs.
2. Vendor queue: view → approve/reject/suspend.
3. Users tab: suspend/activate, promote/demote, set vendor status.
4. Payments tab: ledger + revenue chart (14-day).
5. Categories: create/edit (prompt-based).
6. **Security:** `require_admin`; self-modification blocked.

### WF-009 — Logout
1. Any authenticated user → Sign Out.
2. `POST /api/auth/logout` → session deleted → cookie cleared → `/`.

---

# 6. NON-FUNCTIONAL REQUIREMENTS

| ID | Requirement | Measure (testable) | Priority |
| --- | --- | --- | --- |
| NFR-001 | API response time | All authenticated CRUD endpoints return < 500 ms under single-user local load (TBD for production load). | H |
| NFR-002 | Boot payload latency | `GET /api/bootstrap` returns < 2 s locally with seeded dataset. | H |
| NFR-003 | Concurrent users | System supports ≥ 10 simultaneous users on localhost without errors (TBD for production). | M |
| NFR-004 | Large datasets | Admin lists (payments/orders) cap at 500 rows; notifications cap at 100 — no unbounded payloads. | M |
| NFR-005 | Reliability — data consistency | Multi-vendor checkout runs in a single transaction; any failure rolls back all orders/payments/stock. | C |
| NFR-006 | Availability | Local single-process server; WAL journal; no clustering (production availability target TBD). | M |
| NFR-007 | Backup/recovery | DB is a single SQLite file; backup by file copy (WAL checkpoint). No automated backup exists. | L |
| NFR-008 | Usability — error feedback | Every failed user action surfaces a toast with a human message; no silent failures. | H |
| NFR-009 | Usability — loading states | Portals show loading indicators while fetching; empty states for zero orders/bookings/listings. | M |
| NFR-010 | Usability — responsive | UI reflows at 1024px, 900px, 768px breakpoints; no horizontal scrolling on mobile width. | H |
| NFR-011 | Accessibility | Semantic inputs with labels; keyboard-reachable buttons; contrast via design tokens (no formal a11y audit). | M |
| NFR-012 | Compatibility — browsers | ES-module SPA; targets current Chrome/Edge/Firefox/Safari (no legacy IE). | H |
| NFR-013 | Compatibility — OS | Cross-platform Python backend; browser-only frontend. | M |
| NFR-014 | Scalability | Stateless request handlers; SQLite connection-per-request; WAL allows concurrent readers. Vertical scaling path TBD. | M |
| NFR-015 | Maintainability | Modular ES modules; routers per domain; Pydantic schemas centralized; no build step. | H |
| NFR-016 | Configuration | All tunables (tax, shipping, TTL, lockout, CORS, ports) via env/.env; sane defaults. | H |
| NFR-017 | Data integrity | Foreign keys ON; CHECK constraints on status/enum columns; UNIQUE constraints on email/username/slug/order_number/booking_number. | C |
| NFR-018 | Logging | Uvicorn access logs exist; no application audit log (see Gaps). | M |
| NFR-019 | Time | All timestamps UTC ISO-8601; sessions/payments use epoch ms. | M |

---

# 7. SECURITY REQUIREMENTS

## 7.1 Authentication & credential security

| ID | Requirement | Status | Test |
| --- | --- | --- | --- |
| SEC-001 | Passwords hashed with PBKDF2-HMAC-SHA256, 150,000 iterations, per-user 16-byte salt; plaintext never stored or returned. | Implemented | Inspect DB; verify no hash in any API response. |
| SEC-002 | Password verification uses constant-time comparison (`hmac.compare_digest`). | Implemented | Code review; timing test. |
| SEC-003 | Passwords min 8 / max 128 chars enforced server-side. | Implemented | Boundary tests (7/8/9/128/129). |
| SEC-004 | Login brute-force lockout: ≥5 failures within 10 min → 429 lockout 15 min (per identifier). | Implemented | 5 failed logins → locked; countdown in detail. |
| SEC-005 | Inactive accounts rejected at login (403). | Implemented | Suspend user → login. |
| SEC-006 | Sessions DB-backed; opaque token in HttpOnly cookie; TTL 2h (7d remember). | Implemented | Inspect cookie flags; expiry behavior. |
| SEC-007 | Logout deletes the server session; expired sessions swept. | Implemented | Logout → `/me` 401. |
| SEC-008 | Cookie flags: `HttpOnly`, `SameSite=Lax`, `path=/`; `Secure` configurable via `COOKIE_SECURE` (default off — dev). | Partially implemented (Secure defaults off) | Header inspection; set `COOKIE_SECURE=1` for TLS. |
| SEC-009 | Server-side input validation via Pydantic on all request bodies (lengths, types, enums, ranges). | Implemented | Boundary/fuzz inputs. |
| SEC-010 | Google ID token verified server-side: JWKS kid + RS256 signature + audience + issuer + `email_verified`. | Implemented | Negative tokens → 401. |
| SEC-011 | Google users always `role=USER`, `is_verified=1`; never ADMIN. | Implemented | Code review. |
| SEC-012 | Reserved `admin*` usernames blocked at registration. | Client-side only (server gap — see Gaps) | Attempt username `admin`. |
| SEC-013 | Registration auto-verifies email (`is_verified=1` without OTP) — documented limitation. | Implemented (known trade-off) | See Gaps. |

## 7.2 Authorization & access control

| ID | Requirement | Status | Test |
| --- | --- | --- | --- |
| SEC-014 | Admin endpoints require role `ADMIN` (401 unauth / 403 non-admin). | Implemented | Customer hits `/api/admin/*` → 403. |
| SEC-015 | Vendor hub endpoints require `vendor_status=APPROVED`. | Implemented | Non-approved hits `/api/vendor/products` → 403. |
| SEC-016 | Horizontal privilege escalation prevented: order/booking detail & cancel scoped to owner (403 otherwise); vendor resources scoped to vendor. | Implemented | User A accesses User B's order/booking/listing → 403/404. |
| SEC-017 | Admin cannot modify own account via `/api/admin/users/{id}` (400). | Implemented | Admin PATCH self → 400. |
| SEC-018 | Product visibility hides non-approved vendors (catalog + detail 404 + cart filter). | Implemented | Zenith (pending) products absent; add-to-cart blocked. |
| SEC-019 | Vertical escalation: no client-supplied role/vendor_status is trusted; all gated server-side. | Implemented | Tampered `role` in request has no effect. |
| SEC-020 | Order totals computed server-side; client values never accepted. | Implemented | Tamper prices → ignored. |

## 7.3 Session & CSRF

| ID | Requirement | Status | Test |
| --- | --- | --- | --- |
| SEC-021 | No auth tokens in localStorage; only UI prefs. | Implemented | Inspect localStorage keys. |
| SEC-022 | No CSRF token mechanism; reliance on `SameSite=Lax` cookie. | **Gap (see Section 22)** | Cross-site POST test. |
| SEC-023 | Dotfile/hidden-path requests return 404. | Implemented | `/.env`, `/.git/config` → 404. |
| SEC-024 | Expired/invalid session → 401 on protected endpoints. | Implemented | Tamper cookie → 401. |

## 7.4 Input validation & injection

| ID | Requirement | Status | Test |
| --- | --- | --- | --- |
| SEC-025 | All SQL parameterized (no string concatenation of user data). | Implemented | Code audit; injection attempts. |
| SEC-026 | Path traversal blocked by SPA middleware (dotfile segments) and parameterized path params. | Implemented | `../` traversal → 404. |
| SEC-027 | Email/phone/username/password formats enforced. | Implemented | Boundary/fuzz tests. |
| SEC-028 | Notification mark-read endpoint accepts unvalidated dict — malformed `ids` can 500. | **Gap** | Send string/int `ids`. |
| SEC-029 | CSV import: header whitelist (`name`,`price`), row coercion; **no size/type/row limits**. | Partial (Gap) | Oversize file; non-CSV content. |

## 7.5 API security

| ID | Requirement | Status | Test |
| --- | --- | --- | --- |
| SEC-030 | Error responses never leak stack traces, SQL, or internal paths (generic 500 for API). | Implemented | Force a 500; inspect body. |
| SEC-031 | Sensitive data: admin vendor list returns **unmasked bank account/routing numbers**; admin payments returns gateway transaction IDs + metadata. | **Gap (masking recommended)** | Inspect `/api/admin/vendors`. |
| SEC-032 | `/api/docs`, `/api/redoc`, `/api/openapi.json` public (schema disclosure). | **Gap (production)** | Access docs URL. |
| SEC-033 | Security headers: `X-Content-Type-Options:nosniff`, `X-Frame-Options:DENY`, `Referrer-Policy:strict-origin-when-cross-origin`, `Cache-Control:no-store` on `/api/*`. | Implemented | Inspect response headers. |
| SEC-034 | CORS limited to configured origins, credentials allowed. | Implemented | Cross-origin preflight test. |

## 7.6 Data security & logging

| ID | Requirement | Status | Test |
| --- | --- | --- | --- |
| SEC-035 | Passwords/hashes/salts never returned by any endpoint (admin user list excludes them). | Implemented | Inspect admin responses. |
| SEC-036 | Payment/refund ledger records created for every charge; refunds recorded for vendor-cancelled paid orders. | Implemented (partial — booking charges not recorded) | See Gaps. |
| SEC-037 | Audit logging of admin actions (vendor review, user status change, category edits). | **Missing** | No log statements. |
| SEC-038 | No sensitive data in logs (login failures log nothing; no password/token logging). | Implemented | Inspect logs. |

---

# 8. OWASP-BASED SECURITY REQUIREMENTS

Classification per category: **Confirmed issue**, **Potential risk**, **Requirement**, **Not applicable**.

| OWASP Top 10 (2021) | Exposure | Affected component | Requirement | Must happen | Must NOT happen | Test | Severity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A01 Broken Access Control | Confirmed | Admin PATCH user allows `role=ADMIN` promotion & direct `vendor_status=APPROVED` bypassing review; `/api/admin/*` requires only `require_admin` | Restrict privileged mutations (e.g., only via dedicated review flow); keep `users.vendor_status` and `vendor_profiles.approval_status` in sync | Promotions require explicit admin intent; approval flow is the only way to APPROVED | Any user promoting themselves or bypassing review | Escalation + sync tests | **High** |
| A02 Cryptographic Failures | Requirement | Passwords, sessions | PBKDF2 150k (done); enable `Secure` cookie under TLS; session tokens opaque (done) | Hashes strong; cookie Secure in prod | Plaintext passwords; token in URL/logs | Cookie header inspection | **Medium** |
| A03 Injection (SQL/XSS) | Potential | CSV import; frontend innerHTML; unescaped image URLs; inline `onclick` interpolation | Validate file size/type; escape/sanitize all interpolated values incl. `src` URLs and `t()` params | All user input parameterized/escaped | SQL injection; stored XSS via listing image URL/name | SQLi payloads; XSS payload in product name/description/image URL | **High** |
| A04 Insecure Design | Potential | Order status transitions unrestricted; bookings `pay_now` not charged | Enforce forward-only state machine; charge/refund bookings | Transitions validated | Backward status flips; free service bookings | Transition matrix tests | **High** |
| A05 Security Misconfiguration | Confirmed | OpenAPI docs public; cookie Secure off by default; CORS default dev origins | Gate docs; enforce Secure via env in prod; tighten CORS | Docs internal-only; secure cookie | Schema/stack disclosure | Header & docs inspection | **Medium** |
| A06 Vulnerable/Outdated Components | Requirement | FastAPI/uvicorn/Pydantic/PyJWT | Version pinning + dependency audit (none currently) | Audit runs in CI | Known-CVE deps in prod | `pip-audit`/`pip check` | **Medium** |
| A07 Identification/Authentication Failures | Confirmed | Login lockout is per-identifier (email/username) → attacker can lock out any victim (5 tries); registration auto-verifies email; no MFA | Per-IP throttling as well; optional email verification/OTP; optional MFA | Legit users unaffected by crafted lockouts | Victim lockout DoS; account creation without proof of email | Lockout-DoS test | **High** |
| A08 Software/Data Integrity Failures | Not applicable | No CI/CD pipeline; no signed artifacts | — | — | — | — | — |
| A09 Logging & Monitoring Failures | Confirmed | No audit log; login failures not logged; no app-level monitoring | Log auth failures, admin actions, sensitive ops without secrets | Security events recorded | Silent privilege changes | Log inspection | **Medium** |
| A10 Server-Side Request Forgery | Potential | Google JWKS fetch (hard-coded Google URL — safe); **image URLs in listings are client-side `<img>` only (no server fetch)** | Keep any future image/proxy fetching to allowlisted hosts | SSRF not reachable | Server fetching attacker URLs | Code audit | **Low** |
| Insecure Design — Session Fixation | Not applicable | New session token per login; no pre-auth cookie value reused | — | — | — | — | — |
| CSRF (OWASP ASVS) | Potential | State-changing endpoints cookie-authenticated; SameSite=Lax mitigates cross-site POST | Add CSRF token / double-submit; enforce custom header on state changes | State changes require CSRF proof | Cross-site state changes | Cross-site form POST test | **Medium** |

---

# 9. DATABASE REQUIREMENTS

## 9.1 Entity inventory (SQLite, WAL, FK ON)

| Table | Purpose | PK | FKs / unique / constraints |
| --- | --- | --- | --- |
| `users` | Accounts | `id` | `username UNIQUE`, `email UNIQUE`; `role` default USER; `vendor_status` default NOT_VENDOR; `is_active`, `is_verified` |
| `vendor_profiles` | Vendor business data | `id` | `user_id UNIQUE → users(id) ON DELETE CASCADE`; `approval_status` default pending; `commission_rate` default 0.10; `rating` default 5.0 |
| `categories` | Catalog taxonomy | `id` | `name UNIQUE`, `slug UNIQUE` |
| `products` | Listings (product/service) | `id` | `vendor_id → users(id) CASCADE`; `category_id → categories(id)`; CHECK `type IN (product,service)`, `pricing_type IN (fixed,hourly)`, `status IN (active,inactive)`, `price >= 0` |
| `cart_items` | Cart | auto `id` | `user_id → users CASCADE`, `product_id → products CASCADE`; `UNIQUE(user_id,product_id)`; CHECK `quantity > 0` |
| `orders` | Purchase orders | `id` | `order_number UNIQUE`; `customer_id`,`vendor_id → users(id)`; CHECK order_status/payment_status enums |
| `order_items` | Order lines | auto `id` | `order_id → orders CASCADE` |
| `bookings` | Service appointments | `id` | `booking_number UNIQUE`; `customer_id`,`vendor_id → users(id)`; CHECK status/payment_status enums |
| `reviews` | Product reviews | `id` | `product_id → products CASCADE`, `customer_id → users(id)`; CHECK `rating BETWEEN 1 AND 5`; `verified` |
| `notifications` | In-app messages | `id` | `user_id → users CASCADE`; `is_read` |
| `sessions` | Auth sessions | `id` (opaque token) | `user_id → users CASCADE`; `expires_at` (epoch ms) |
| `payments` | Payment ledger | `id` | `order_id → orders SET NULL`, `booking_id → bookings SET NULL`, `user_id → users`; CHECK status |
| `login_attempts` | Lockout tracking | auto `id` | `identifier`; `locked_until`, `attempted_at` |
| `promo_codes` | Promotions | `code` | `discount_pct`, `active` |
| `app_settings` | Key/value settings | `key` | — |

## 9.2 Sensitive data in DB
- Password hash + salt: `users.password_salt`, `users.password_hash` (must never be exposed).
- Bank details: `vendor_profiles.bank_name/routing/account` (admin-viewable today unmasked; see SEC-031).
- Session tokens: `sessions.id` (opaque; never exposed).
- Payment metadata/gateway IDs: `payments.*`.

## 9.3 CRUD access matrix (who can touch what)

| Entity | Create | Read | Update | Delete |
| --- | --- | --- | --- | --- |
| users | Guest (self register) | Admin (all); self (via /me) | Self (profile); Admin | Admin (indirect via is_active) — no hard delete endpoint |
| vendor_profiles | User (apply) | Owner; Admin (all) | Owner (profile/settings); Admin (review fields) | — |
| products | Approved vendor | Public (approved vendors' active); owner; Admin | Owner; Admin (no endpoint — indirect) | Owner (also removes from carts) |
| cart_items | Owner (API only) | Owner (server summary) | Owner | Owner; checkout auto-clear; vendor product delete cascade |
| orders | Checkout flow (customer) | Owner (customer); vendor (own suborders); Admin | Customer cancel (own, unpaid); vendor status (own); Admin (via orders read only) | — |
| order_items | Checkout | Same as orders | — | Cascade with order |
| bookings | Customer | Customer (own); vendor (own); Admin (none) | Customer cancel; vendor confirm/decline/cancel/reschedule | — |
| reviews | Customer | Public (product detail) | — | — (none) |
| notifications | System events | Owner | Owner (mark read) | — |
| sessions | Login/register/google | — | — | Logout; expiry sweep |
| payments | Checkout/refund | Admin; owner (via order detail payment) | Vendor-cancel sets refunded | — |
| categories | Admin | Public | Admin | — (no delete endpoint) |
| promo_codes | Seed only | — | — | — |

**Unauthorized ops that must be prevented:** cross-tenant reads (SEC-016), self-promotion (SEC-014/017), creating payments outside checkout, modifying orders/bookings outside the documented roles/statuses, deleting other vendors' products.

---

# 10. API REQUIREMENTS

Full endpoint inventory (56 endpoints). Auth legend: **P**=Public, **S**=Session, **A**=ADMIN, **V**=Approved Vendor, **SA**=Session or approved vendor (none use this).

| # | Method + Path | Auth | Purpose | Key validation / business logic |
| --- | --- | --- | --- | --- |
| 1 | POST `/api/auth/register` | P | Register + auto-login | dup 409; PBKDF2; session |
| 2 | POST `/api/auth/login` | P | Login | lockout; inactive 403; timing-safe |
| 3 | POST `/api/auth/logout` | P | Logout | delete session; clear cookie |
| 4 | GET `/api/auth/me` | S | Current user + vendor_profile | — |
| 5 | POST `/api/auth/google` | P | Google SSO | JWKS verify; 503 unconfigured |
| 6 | PATCH `/api/auth/profile` | S | Update profile / current_mode | length limits |
| 7 | GET `/api/bootstrap` | P(opt S) | One-shot boot payload | approved-vendor gating |
| 8 | GET `/api/config` | P | Public config | no secrets |
| 9 | GET `/api/catalog` | P(opt S) | Categories + products | approved gating |
| 10 | GET `/api/categories` | P | Category list | — |
| 11 | GET `/api/catalog/products/{id}` | P(opt S) | Product detail + vendor + reviews + similar | 404 hide non-approved |
| 12 | GET `/api/catalog/search` | P(opt S) | Search | LIKE filters |
| 13 | POST `/api/catalog/products/{id}/reviews` | S | Submit review | owner 403; dup 409; verified calc |
| 14 | GET `/api/cart` | S | Cart summary | filters inactive/non-approved |
| 15 | POST `/api/cart/items` | S | Add item | vendor 403; stock 409 |
| 16 | PATCH `/api/cart/items/{id}` | S | Update qty (0 deletes) | stock 409 |
| 17 | DELETE `/api/cart/items/{id}` | S | Remove item | — |
| 18 | DELETE `/api/cart` | S | Clear cart | — |
| 19 | GET `/api/checkout/summary` | S | Server totals + promo | empty 400; promo 400 |
| 20 | POST `/api/checkout` | S | Place order(s) + payment | stock 409; address 422; 503 provider; transaction |
| 21 | GET `/api/orders` | S | Own orders | scoped |
| 22 | GET `/api/orders/{id}` | S | Order detail | 403 not owner |
| 23 | POST `/api/orders/{id}/cancel` | S | Cancel unpaid own order | 403/409; stock restore |
| 24 | GET `/api/bookings` | S | Own bookings | scoped |
| 25 | POST `/api/bookings` | S | Create booking | service 404; vendor 403; slot 422 |
| 26 | POST `/api/bookings/{id}/cancel` | S | Cancel own booking | 403/409 |
| 27 | POST `/api/vendor/apply` | S | Submit application | idempotent approved/pending |
| 28 | GET `/api/vendor/application` | S | Own application status | — |
| 29 | GET `/api/vendor/profile` | V | Own profile | — |
| 30 | PUT `/api/vendor/profile` | V | Update profile | — |
| 31 | GET `/api/vendor/products` | V | Own listings | scoped |
| 32 | POST `/api/vendor/products` | V | Create listing | category fallback |
| 33 | PUT `/api/vendor/products/{id}` | V | Update own listing | 404 not own |
| 34 | DELETE `/api/vendor/products/{id}` | V | Delete listing (+ cart removal) | 404 not own |
| 35 | POST `/api/vendor/products/import` | V | CSV bulk import | 422 headers; no size limit |
| 36 | GET `/api/vendor/bookings` | V | Own bookings | scoped |
| 37 | PATCH `/api/vendor/bookings/{id}` | V | confirm/decline/cancel | paid-decline 409 |
| 38 | POST `/api/vendor/bookings/{id}/reschedule` | V | Reschedule | pending/confirmed only |
| 39 | GET `/api/vendor/orders` | V | Own orders | scoped |
| 40 | PATCH `/api/vendor/orders/{id}` | V | Order status (+refund) | cancelled 409 |
| 41 | GET `/api/vendor/stats` | V | Vendor KPIs | live SQL |
| 42 | GET `/api/admin/dashboard` | A | Platform KPIs | — |
| 43 | GET `/api/admin/users` | A | All users | no hashes |
| 44 | PATCH `/api/admin/users/{id}` | A | Update user | self 400; 404 |
| 45 | GET `/api/admin/vendors` | A | All vendors (+bank) | **bank exposure** |
| 46 | POST `/api/admin/vendors/{id}/review` | A | Approve/reject/suspend | 404; 422 decision |
| 47 | GET `/api/admin/payments` | A | Ledger (500) | gateway IDs exposed |
| 48 | GET `/api/admin/orders` | A | All orders (500) | — |
| 49 | GET `/api/admin/revenue` | A | 14-day revenue | orders only |
| 50 | GET `/api/admin/categories` | A | Categories + counts | — |
| 51 | POST `/api/admin/categories` | A | Create category | dup slug 409 |
| 52 | PATCH `/api/admin/categories/{id}` | A | Update category | 404 |
| 53 | GET `/api/notifications` | S | Own notifications (100) | scoped |
| 54 | GET `/api/notifications/unread-count` | S | Unread count | — |
| 55 | PATCH `/api/notifications/read` | S | Mark read (ids/all) | unvalidated dict (gap) |
| 56 | POST `/api/notifications/mark-all-read` | S | Mark all read | — |
| — | GET `/api/docs`, `/api/redoc`, `/api/openapi.json` | P | API docs | public (gap) |

**Per-endpoint test inputs (representative):** each endpoint must be tested with: valid payload, missing fields, wrong types, out-of-range values, wrong auth (none/other-role/other-user), and tampered IDs — see Section 17.

---

# 11. UI REQUIREMENTS

| Screen | Purpose | Users | Key inputs/actions | Validation | Security | Responsive |
| --- | --- | --- | --- | --- | --- | --- |
| Landing (`/`) | Hero search, categories, businesses, featured, trust, vendor CTA | Guest+all | Search, category cards, Book Now, Add to Cart, Apply | none (search encodes) | escaped text; unescaped `src`/onclick (gap) | 900px breakpoint |
| Catalog (`/products`, `/categories/:slug`, `/search`) | Browsing/filter/sort | Guest+all | filters, sort, view mode, qty | price min=0 | escaped text; unescaped img src | 1024px/768px |
| Product detail (`/products/:id`) | Gallery/specs/reviews/actions | Guest+all | qty, add cart, book, review form | review comment required; rating 1–5 | auth gated review | 1024px |
| Cart drawer (`/cart`) | Items, promo, totals | Auth | qty ±, remove, promo | promo server-validated | — | 768px |
| Checkout (`/checkout`) | Shipping→payment→review | Auth | address fields, payment radios | name/street/city required (client); street/city server 422 | server totals | 768px |
| Account hub (`/account`) | Customer portal (orders/bookings/profile) + vendor status | Auth | tabs, cancel, invoice, profile save | none client-side | scoped data | 768px |
| Vendor hub (`/vendor`) | Catalog/bookings/orders/settings | Approved vendor | CRUD, import/export, status updates | listing modal minimal; application validations | `renderVendorDenied` for others | 768px |
| Admin portal (`/admin`) | Vendors/payments/users/categories | Admin | prompts (reject feedback, category) | — | client guard + server admin | 768px |
| Auth modal (`/signin`,`/signup`) | Login/register/Google | Guest | identifier, password, remember; full name/email/phone/username/password/confirm | email regex; password ≥8; match; reserved username | credential only to server | — |

**Global UI requirements:** consistent header (search, cart, bell, account, admin link by role, language, theme), toast notifications, loading/empty states per portal, mobile wrap behavior (no hamburger menu), dark-mode opt-in (no `prefers-color-scheme`).

---

# 12. ERROR HANDLING REQUIREMENTS

| Scenario | Required behavior | Status |
| --- | --- | --- |
| Invalid input (Pydantic) | 422 with field errors; frontend toast | Implemented |
| Missing required data | Client toast / server 422/400 | Implemented |
| Duplicate email/username | 409; user-friendly message | Implemented |
| Duplicate product review | 409 | Implemented |
| Duplicate category slug | 409 | Implemented |
| Wrong credentials | 401 | Implemented |
| Locked account | 429 with seconds remaining | Implemented |
| Inactive account | 403 | Implemented |
| Unauthorized role | 403 | Implemented |
| Unauthenticated | 401 | Implemented |
| Not-your-resource | 403 (order/booking) / 404 (vendor resource) | Implemented |
| Out of stock | 409 with available count | Implemented |
| Empty cart checkout | 400 | Implemented |
| Payment provider unconfigured | 503 with clear message | Implemented |
| Network failure (client) | ApiError(0) → toast | Implemented |
| Unexpected server error | API 500 generic body, no stack trace | Implemented |
| Malformed notification ids | Should be 400; currently 500 | **Gap** |
| CSV errors | 422 header errors; per-row skip | Implemented (row-level silent skips) |

**Error-message hygiene:** messages must never contain passwords, tokens, DB credentials, stack traces, internal paths, or SQL (verified for API 500 handler).

---

# 13. BUSINESS RULES

| ID | Rule | Reason | Trigger | Expected behavior | Exceptions | FR | Test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BR-001 | Tax = 5% of subtotal (server config) | Government compliance | Checkout | `tax = subtotal × 0.05` | — | FR-012/013 | Totals equal charge |
| BR-002 | Shipping free if suborder subtotal > 500,000 TZS else flat 25,000 TZS, **per vendor suborder** | Delivery economics | Checkout | multi-vendor cart can incur N shipping fees | exactly `>` threshold | FR-012/013 | 3-vendor cart → 3 shipping rules |
| BR-003 | Only APPROVED + active vendors' active products are public/sellable | Trust & compliance | Catalog/bootstrap/cart | hidden from guest views; add-to-cart 403 | vendor sees own products | FR-001/011 | pending vendor hidden |
| BR-004 | Username: 3–40 chars; forbidden ` <>"':/\|?*`; `admin*` reserved (client) | Naming hygiene | Register | server 422 on bad chars | — | FR-002 | fuzz usernames |
| BR-005 | Password 8–128 chars | Security | Register | 422 <8; 422 >128 | — | FR-002 | boundary |
| BR-006 | Email/username unique; email lowercase | Identity | Register | 409 duplicate | — | FR-002 | dup tests |
| BR-007 | 5 failures/10 min → 15-min lockout per identifier | Brute force | Login | 429 + remaining seconds | per-identifier only | FR-003 | 5× wrong → lock |
| BR-008 | Session TTL 2h; remember 7 days | Session hygiene | Login | cookie max-age per flag | — | FR-003 | expiry |
| BR-009 | Google requires verified email | Identity | Google | reject unverified (401) | — | FR-005 | — |
| BR-010 | Google users always USER; never ADMIN | Privilege safety | Google | role=USER | — | FR-005 | code |
| BR-011 | `current_mode` only CUSTOMER/VENDOR; UI blocks VENDOR unless approved | UX/authority | Profile | server ignores invalid; store.setMode blocked | — | FR-007 | — |
| BR-012 | Cart items must be active products of approved vendors | Catalog trust | Cart add | 403 vendor; 404 inactive | — | FR-011 | — |
| BR-013 | Quantity 1–99; product stock enforced incl. merged cart qty | Inventory | Cart/checkout | 409 on exceed | services unlimited | FR-011/013 | stock edge |
| BR-014 | Services never decrement stock | Service model | Checkout | no stock change | — | FR-013 | — |
| BR-015 | Promo SAVE10/SAVE15 = 10%/15% off subtotal; code stored uppercase; no usage caps/expiry (only `active`) | Marketing | Checkout | 400 invalid/expired; discount per suborder | — | FR-012/013 | promo math |
| BR-016 | Payment charges only via gateway; sandbox charges labeled; live requires creds (503 otherwise) | Integrity | Checkout | `sandboxMode` + `gatewayNote` in response | — | FR-013 | — |
| BR-017 | Vendor-cancelled **paid** order → payment `refunded` (ledger) | Settlements | Vendor order PATCH | payments row updated | customer cancel doesn't refund | FR-020 | refund ledger |
| BR-018 | Customer may cancel only unpaid, non-delivered/cancelled orders | Fulfillment integrity | Order cancel | 409 otherwise | contact support msg | FR-015 | — |
| BR-019 | Customer cancel restores stock | Inventory | Order cancel | products stock += qty | vendor cancel doesn't | FR-015 | stock restore |
| BR-020 | Bookings always start `pending`; never auto-confirm | Vendor control | Booking create | status=pending | — | FR-016 | test asserts pending |
| BR-021 | Booking time slot must be in `availability_slots` (if any) | Scheduling | Booking create | 422 otherwise | date not checked vs availability_days (gap) | FR-016 | slot test |
| BR-022 | `pay_now` booking sets `payment_status=due`; **no charge executed** | Scope note | Booking create | no payments row | — | FR-016 | code |
| BR-023 | Booking state machine: pending→confirmed/declined/cancelled; decline of paid booking 409; reschedule only pending/confirmed | Vendor control | Vendor actions | enforced subset | vendor-cancel has no paid guard (gap) | FR-018/019 | state tests |
| BR-024 | Review: authenticated, non-owner, one per product; `verified` iff paid non-cancelled order | Trust | Review submit | verified flag; rating recomputed | vendor rating never recomputed (gap) | FR-021 | verified logic |
| BR-025 | Vendor revenue = sum of paid, non-cancelled order totals (gross, no commission) | Reporting | Stats | SQL formula | commission_rate unused (gap) | FR-028 | revenue math |
| BR-026 | Admin revenue excludes bookings | Reporting | Admin revenue | orders only | docstring says otherwise (gap) | FR-032 | — |
| BR-027 | Order status allowed set: processing/shipped/delivered/cancelled; no forward-only enforcement | Fulfillment | Vendor order PATCH | any-to-any except cancelled | — | FR-020 | transition matrix |

---

# 14. REQUIREMENTS TRACEABILITY MATRIX (RTM)

Representative mapping (abbreviated for brevity — extends to all FR/NFR/SEC/BR):

| Requirement | Module | Role | Workflow | Security Req | Test Scenario |
| --- | --- | --- | --- | --- | --- |
| FR-001 | Catalog | Guest | WF-002 browse | SEC-018 | Catalog shows approved vendors only |
| FR-002 | Auth | Guest | WF-001 | SEC-001, SEC-009 | Register valid/dup/invalid |
| FR-003 | Auth | All | WF-001 | SEC-004, SEC-005 | Login success/lockout/inactive |
| FR-005 | Auth | Guest | WF-001 | SEC-010 | Google valid/invalid/503 |
| FR-011 | Cart | Customer | WF-002 | SEC-018 | Cart stock/vendor rules |
| FR-013 | Checkout | Customer | WF-002 | SEC-020, BR-001/002/015 | Totals=charge; multi-vendor split |
| FR-015 | Orders | Customer | WF-006 | SEC-016 | Cancel guards; stock restore |
| FR-016 | Bookings | Customer | WF-004 | BR-020/021 | Booking starts pending; slot validation |
| FR-018/019 | Vendor | Approved vendor | WF-004 | SEC-015/016 | Confirm/decline/reschedule scoping |
| FR-020 | Vendor | Approved vendor | WF-005 | SEC-015 | Order status + refund ledger |
| FR-021 | Catalog | Customer | WF-007 | BR-024 | Verified review badge |
| FR-022 | Vendor | Customer | WF-003 | SEC-015 | Application → PENDING; admin notified |
| FR-030 | Admin | Admin | WF-003 | SEC-014 | Approve/reject/suspend |
| FR-031 | Admin | Admin | WF-008 | SEC-017 | User management; self-block |
| FR-032 | Admin | Admin | WF-008 | SEC-031 | Ledger + revenue |
| FR-034 | Notifications | All | WF-002…005 | SEC-016 | Notification creation points |
| SEC-004 | Auth | All | WF-001 | — | Lockout after 5 fails |
| SEC-016 | All portals | All | WF-002…006 | — | Cross-user 403 tests |
| SEC-018 | Catalog | Guest | WF-002 | — | Pending vendor hidden |
| BR-015 | Checkout | Customer | WF-002 | — | Promo math SAVE10/SAVE15 |

---

# 15. TESTABILITY REQUIREMENTS

| Area | Testability | Notes / rewrites |
| --- | --- | --- |
| Auth (register/login/logout/google/me/profile) | **Testable** | Live-server + unit; Google happy-path needs real creds (partial w/o). |
| Catalog/search/detail/reviews | **Testable** | — |
| Cart/checkout/orders | **Testable** | Already covered by 33-check harness. |
| Bookings lifecycle | **Testable** | — |
| Vendor application + hub | **Testable** | — |
| Admin governance | **Testable** | — |
| Notifications | **Testable** | Malformed-ids negative case must be added. |
| Performance | **Partially Testable** | Local baselines only; no load tooling installed (TBD). |
| Concurrency | **Partially Testable** | No stress tooling; SQLite WAL supports concurrency (TBD). |
| Availability/uptime | **Not Testable today** | No monitoring; define SLO before testing. |
| Accessibility | **Partially Testable** | No a11y tooling; manual checks only. |
| Compatibility matrix | **Testable** | Manual across browsers; no CI browser grid. |
| CSRF | **Testable** | Cross-site POST test can be built. |
| Google SSO full flow | **Partially Testable** | Requires real client ID + network. |
| Live payments | **Not Testable** | No real provider configured (by design). |

Non-testable items rewritten: NFR-001 "fast" → "all CRUD endpoints < 500 ms single-user local; bootstrap < 2 s" (values are local baselines — production values **TBD**).

---

# 16. SECURITY TESTING REQUIREMENT MATRIX

| Security Area | Req ID | Component | Test Objective | Expected Secure Behavior | Severity |
| --- | --- | --- | --- | --- | --- |
| Authentication | SEC-001/002/003 | auth | Password hashing & constant-time verify | No plaintext; timing-safe | Critical |
| Authentication | SEC-004/005 | login | Brute-force & disabled accounts | 429 lockout; 403 inactive | High |
| Authentication | SEC-010 | google | Token verification | Forged token rejected 401 | High |
| Session | SEC-006/007/008/024 | sessions | Cookie flags, TTL, invalidation | HttpOnly/Lax; logout kills session; expired→401 | High |
| Authorization | SEC-014/015 | admin/vendor | Role & status checks | 403 on escalation | Critical |
| Authorization | SEC-016/017 | orders/bookings/vendor/admin | IDOR & self-modify | 403/404 cross-user; 400 self-admin | Critical |
| Access control | SEC-018 | catalog | Approved-vendor visibility | Hidden + add-to-cart blocked | High |
| Input validation | SEC-009/029 | schemas/CSV | Boundary + fuzz | 422; row coercion | High |
| Injection | SEC-025/026 | all SQL | SQLi + traversal | Parameterized; 404 | Critical |
| XSS | SEC-027 / §8 | frontend | Stored XSS via name/image | Escaped render; sanitized src | High |
| CSRF | SEC-022 | state-changing API | Cross-site request | No state change without origin/SameSite | Medium |
| File upload | SEC-029 | CSV import | Size/type/rows | Reject oversize/malformed | Medium |
| API security | SEC-030…034 | middleware/routers | Error hygiene, headers, CORS, docs | Generic errors; headers; locked CORS; docs gated | Medium |
| Data exposure | SEC-031/035/036 | admin/vendor | Bank details, hashes, ledger | No hashes; bank masked; refunds recorded | High |
| Rate limiting | SEC-004 | login | Lockout; other endpoints | Only login limited (documented) | Medium |
| Security headers | SEC-033 | middleware | Header presence | nosniff/DENY/referrer/no-store | Medium |
| Configuration | SEC-008/032 | config | Cookie Secure; docs | Secure=1 in prod; docs internal | Medium |
| Logging | SEC-037/038 | app | Audit trail | Admin actions logged; no secrets | Medium |
| Dependency security | OWASP A06 | stack | Version audit | No known-CVE versions | Medium |

---

# 17. FUNCTIONAL TESTING REQUIREMENT MATRIX

| Req ID | Function | Preconditions | Test Objective | Expected Result | Priority |
| --- | --- | --- | --- | --- | --- |
| FR-001 | Guest browse | Seeded DB | Public catalog only approved/active | Correct dataset | C |
| FR-002 | Register | Fresh email/username | Valid + dup + weak password + reserved username | 201/409/422 | C |
| FR-003 | Login | Active user | Correct/wrong/locked/inactive/remember | 200/401/429/403 | C |
| FR-004 | Logout | Logged in | Session invalidated | 200; /me 401 | C |
| FR-005 | Google | Client id set | Valid/fake/unconfigured | 200/401/503 | H |
| FR-008 | Filters/sort | Hydrated store | Each filter & sort | Correct subset/order | H |
| FR-011 | Cart | Approved product | Add/merge/stock/remove/clear | Correct summary | C |
| FR-012/013 | Checkout | Non-empty cart | Totals; promo; multi-vendor; stock; rollback; notify | Orders+payments; totals=charge | C |
| FR-015 | Cancel order | Unpaid order | Paid/delivered/own guards; stock restore | Correct 403/409 or cancel | H |
| FR-016/017 | Bookings | Service listing | Create pending; slot; cancel | pending + notify | C |
| FR-018/019 | Vendor booking actions | Own booking | Confirm/decline(reason)/reschedule; paid-decline | Correct status + notify | H |
| FR-020 | Vendor order status | Own order | processing→shipped→delivered; cancelled+paid→refund | Status + refunded payment | H |
| FR-021 | Reviews | Purchased product | Verified flag; owner 403; dup 409; rating recompute | verified true/false | H |
| FR-022/030 | Vendor lifecycle | Applicant | Apply→pending→approve/reject/suspend | Status transitions + notifications | C |
| FR-025/026 | Listings | Approved vendor | CRUD; import CSV | Persisted; created count | C |
| FR-028/029 | Stats/Dashboard | Data present | KPIs formulas | Correct counts/revenue | H |
| FR-031/032/033 | Admin mgmt | Admin | Users, ledger, revenue, categories | Correct CRUD + guards | H |
| FR-034 | Notifications | Trigger events | Each creation point + read flows | Correct feed/unread | M |
| FR-037 | Receipt | Completed order | Invoice render | Correct totals | M |

---

# 18. EDGE CASE REQUIREMENTS

| Case | Expected behavior | Status |
| --- | --- | --- |
| Empty email/password/login fields | Client toast + server 422 | Implemented |
| Password 7/8/9/128/129 chars | 7→422; 8/9/128 ok; 129→422 | Implemented |
| Username 2/3/40/41 chars + special chars | boundaries 422; valid 3–40 | Implemented |
| Quantity 0/1/99/100 in cart | 0 removes; 100→422/409 | Implemented |
| Stock exactly = qty; qty = stock+1 | allow at =; 409 at +1 | Implemented |
| Merge cart qty exceeding stock | 409 | Implemented |
| Subtotal exactly = 500,000 (threshold) | shipping charged (rule is `>`); = threshold → 25,000 | Implemented (verify) |
| Subtotal 500,001 | free shipping | Implemented |
| Empty cart checkout / summary | 400 | Implemented |
| Unknown promo / empty promo | 400 / no promo | Implemented |
| Booking slot not in availability | 422 | Implemented |
| Booking date not in availability_days | **Accepted (no check)** — gap | See Gaps |
| Cancel already-cancelled booking/order | 409 | Implemented |
| Cancel paid order (customer) | 409 | Implemented |
| Decline paid booking | 409 | Implemented |
| Vendor reschedule non-pending/confirmed | 409 | Implemented |
| Update cancelled order (vendor) | 409 | Implemented |
| Duplicate review (same product) | 409 | Implemented |
| Review own product | 403 | Implemented |
| Non-existent product/order/booking id | 404 | Implemented |
| Cross-user ids | 403/404 | Implemented |
| `.env` / dotfiles | 404 | Implemented |
| Path traversal segments | 404 | Implemented |
| Expired session mid-use | 401 (no client redirect — gap) | See Gaps |
| Malformed notification ids | Should 400; currently 500 | See Gaps |
| CSV: missing headers | 422 | Implemented |
| CSV: non-numeric price / huge file | row skipped / no limit (gap) | See Gaps |
| Simultaneous checkout of same stock | transaction + busy_timeout; last-writer wins | Test |
| Unicode/Swahili names & descriptions | escaped + stored (UTF-8) | Test |
| Large image URL strings (max 8) | stored as strings; src unescaped (gap) | See Gaps |

---

# 19. REQUIREMENT PRIORITIZATION

**Critical:** FR-002/003/011/013/016 (auth + money + booking core), SEC-001/002/003, SEC-014/015/016/017, SEC-025/026, BR-001/002/012/013/015/016 — correctness of identity, authorization, money math, and stock is the product's integrity.
**High:** FR-005/007/014/015/018/019/020/021/022/025/028/029/030/031/032, SEC-004/005/006/007/010/018/020/023/030/031/035/036, NFR-001/002/005/008/010/012/017, BR-003/007/017/018/019/020/021/024.
**Medium:** FR-010/023/024/026/033/034/035/037/038, SEC-008/022/029/032/033/034/037, most NFRs.
**Low:** FR-027/036, SEC-038, cosmetic/responsive polish.

---

# 20. REQUIREMENT QUALITY REVIEW

**Completeness:** Functional coverage is strong; gaps exist in: session-expiry UX (no 401 interceptor), vendor rating recomputation, booking `pay_now` charging, commission application, order-transition state machine, email verification, admin audit logging.
**Consistency:** Minor inconsistencies found: `require_vendor_or_admin` defined but unused; `/api/admin/revenue` docstring says bookings but query excludes them; `commission_rate` column vs. no usage; `vendor_profiles.rating` vs. never recomputed.
**Correctness:** 33/33 integration checks pass; checkout totals equal charges; visibility rules verified.
**Unambiguity:** Status enums and business rules are explicit and testable.
**Testability:** All FRs mapped to test objectives; NFRs rewritten to measurable values where possible (production values marked TBD).
**Traceability:** RTM in Section 14.
**Security & validation:** Coverage documented with confirmed issues in Section 22.
**Feasibility:** All requirements implementable; a few are recommendations (audit log, CSRF token, state machines).

---

# 21. SYSTEM GAPS AND RECOMMENDATIONS

Each item: **Existing requirement** (implemented) / **Missing requirement** (not implemented) / **Potential risk** / **Recommendation**.

1. **Login lockout DoS — Confirmed risk.** Lockout is per-identifier: 5 failed logins on `victim@x.com` locks the victim out for 15 min (messages in 429 reveal remaining seconds). **Recommendation:** add per-IP throttling and/or CAPTCHA; keep per-identifier lockout but also alert/notify on lock.
2. **No CSRF token — Missing requirement.** State-changing endpoints rely on `SameSite=Lax` only. **Recommendation:** add double-submit cookie or require a custom header on mutations.
3. **Admin bank-data exposure — Confirmed issue.** `GET /api/admin/vendors` returns unmasked `bank_account`/`bank_routing`. **Recommendation:** mask (e.g. `•••• 1234`) and expose full values only via an audited endpoint.
4. **Admin privilege path — Confirmed issue.** `PATCH /api/admin/users/{id}` can set `role=ADMIN` or `vendor_status=APPROVED` directly, bypassing the review flow and desyncing `users.vendor_status` vs `vendor_profiles.approval_status`. **Recommendation:** route vendor approval through the review endpoint only; log role promotions; sync statuses.
5. **Commission dead code — Confirmed issue.** `commission_rate` (0.10) never applied; vendor stats return gross revenue. **Recommendation:** implement commission/net revenue or remove the column to avoid confusion.
6. **Bookings never charged — Missing requirement.** `pay_now` sets `payment_status='due'` but no gateway call/payments row. **Recommendation:** either charge on confirm or relabel as "pay at venue"; update UI text accordingly.
7. **Booking cancellation lacks payment guard — Confirmed issue.** A paid (or confirmed) booking can be cancelled by customer with no refund handling; vendor `cancelled` has no paid guard (only `declined`). **Recommendation:** apply the same refund-before-cancel rule used for decline.
8. **Vendor order-cancel doesn't restore stock — Confirmed issue.** Only customer cancel restores stock. **Recommendation:** restore stock on vendor cancel too (or reserve stock semantics).
9. **Order state machine unrestricted — Confirmed issue.** Any allowed status → any allowed status (e.g. delivered → processing). **Recommendation:** enforce forward-only transitions.
10. **No 401 session-expiry handling — Confirmed issue (UX).** Client keeps stale `currentUser` after cookie expiry; no global redirect. **Recommendation:** global `ApiError(401)` interceptor → clear state + open sign-in.
11. **Stored XSS surfaces — Potential risk.** Unescaped image `src` and inline `onclick` interpolations; `t()` interpolation is raw; promo code reflected unescaped. **Recommendation:** sanitize `src` (allow http/https only), move inline handlers to addEventListener with `data-id` attributes, escape `t()` params.
12. **CSV import limits — Missing requirement.** No file size/type/row cap. **Recommendation:** enforce size (e.g. 1 MB) and row cap; reject non-CSV content-types.
13. **Notification read endpoint — Confirmed issue.** Unvalidated dict; malformed `ids` → 500. **Recommendation:** typed Pydantic schema (`ids: list[str] = []`).
14. **Public API docs — Confirmed issue (prod).** `/api/docs`, `/api/redoc`, `/api/openapi.json` unauthenticated. **Recommendation:** gate behind config or disable in production.
15. **No audit logging — Missing requirement.** Admin actions and auth failures are not logged. **Recommendation:** structured audit log (no secrets).
16. **Email verification auto-set — Confirmed trade-off.** `is_verified=1` on register without OTP. **Recommendation:** optional OTP flow; at minimum note in production docs.
17. **Vendor rating never recomputed — Confirmed issue.** `vendor_profiles.rating` stays seeded. **Recommendation:** recompute from product reviews or add vendor reviews.
18. **`legal_permit` is a string — Missing requirement (compliance).** No permit document upload/verification artifact. **Recommendation:** add document upload + admin review endpoint, or document the reference-only scope.
19. **Cookie `Secure` default off — Confirmed issue (prod).** **Recommendation:** force `COOKIE_SECURE=1` behind TLS in production.
20. **`require_vendor_or_admin` unused — Cleanup.** Remove or wire up.

---

# 22. FINAL REQUIREMENTS CATALOG

| Prefix | Count (approx) | Description |
| --- | --- | --- |
| **FR** | 38 | Functional requirements (FR-001…FR-038) |
| **NFR** | 19 | Non-functional (NFR-001…NFR-019) |
| **SEC** | 38 | Security (SEC-001…SEC-038) |
| **BR** | 27 | Business rules (BR-001…BR-027) |
| **UI** | 10 screens | UI/UX (Section 11) |
| **DB** | 16 tables | Database (Section 9) |
| **API** | 56 endpoints | API (Section 10) |

Every FR/SEC/BR carries a unique ID, description, priority, source module, and testability status as defined in Sections 3/7/13.

---

# 23. FINAL TESTING READINESS ASSESSMENT

| Discipline | Readiness | Notes / what's missing |
| --- | --- | --- |
| **Functional Testing** | **Ready** | All FRs are traceable and testable; a 33-check integration harness already passes. Extend with negative/boundary cases from Sections 17/18. |
| **Security Testing** | **Partially Ready** | Strong coverage of authz, injection, session, and data-exposure tests. Missing/in-flight: CSRF token decision, login-lockout DoS mitigation, bank-detail masking, admin audit log, and XSS hardening (escaped `src`/handlers). Fix or explicitly accept items in Section 21 before pen-test sign-off. |
| **Performance Testing** | **Partially Ready** | Local baselines only (CRUD < 500 ms, bootstrap < 2 s). No load/soak tooling installed; production response-time targets are TBD; SQLite concurrency ceiling untested. |
| **Usability Testing** | **Partially Ready** | Manual scripts can be built from Section 11; no automated a11y checks; session-expiry UX gap (no 401 redirect) should be fixed first. |

---

*End of report. All facts were derived from the current source tree (`server/`, `static/`, `tests/test_integration.py`, `README.md`, `.env.example`) on 2026-08-19.*
