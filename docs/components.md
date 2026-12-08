# Components of Agiza Nyumbani

This is the component catalogue: which parts are **reused** (published by
someone else and installed or called), which are **original** (written for
this project), the interfaces they use to talk to each other, and why each
reused component was chosen. Versions are the exact ones pinned in
`requirements.txt`; facts about each project were checked on PyPI and GitHub
on 2026-12-07. Licences are summarised in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

**What counts as a component here.** A component is a unit with a documented
interface that can be deployed and replaced independently (Szyperski;
Sommerville, *Software Engineering*, ch. 16). Two kinds are reused:

- **Library components**, downloaded from PyPI and installed with
  `pip install -r requirements.txt`, then called in-process.
- **Service components**, hosted by a provider and called over a documented
  HTTPS API. They provide an interface but cannot be installed.

## 1. Reused library components

| # | Component | Pinned version | Licence | Language / platform | What it does in Agiza Nyumbani | Where it is called | Source and registry | Documented API |
|---|---|---|---|---|---|---|---|---|
| L1 | **FastAPI** | 0.141.1 | MIT | Python ≥3.11, ASGI | Web framework: routing of the 79 REST operations, dependency injection (`Depends`), request validation through Pydantic, auto-generated OpenAPI docs at `/api/docs` | `server/main.py` (app), every file in `server/routers/` | [GitHub](https://github.com/fastapi/fastapi) · [PyPI](https://pypi.org/project/fastapi/) | https://fastapi.tiangolo.com/ |
| L2 | **Starlette** | 1.6.0 | BSD-3-Clause | Python ≥3.11, ASGI | Toolkit under FastAPI; used directly for CORS middleware, HTTP exception handling and serving static files | `server/main.py` | [GitHub](https://github.com/Kludex/starlette) · [PyPI](https://pypi.org/project/starlette/) | https://starlette.dev/ |
| L3 | **Uvicorn** | 0.52.4 | BSD-3-Clause | Python ≥3.11 | ASGI HTTP server that runs the application | `server/main.py` (`uvicorn.run`) | [GitHub](https://github.com/Kludex/uvicorn) · [PyPI](https://pypi.org/project/uvicorn/) | https://uvicorn.dev/ |
| L4 | **Pydantic** | 2.13.4 | MIT | Python ≥3.10 (core in Rust) | Validates every request body against 25 models (lengths, patterns, ranges, e-mail format) | `server/schemas.py` | [GitHub](https://github.com/pydantic/pydantic) · [PyPI](https://pypi.org/project/pydantic/) | https://docs.pydantic.dev/ |
| L5 | **psycopg 3** (+ psycopg-binary) | 3.3.4 | LGPL-3.0-only | Python ≥3.10, bundles libpq | PostgreSQL driver: connections, parameterised queries, rows as dicts | `server/db.py` (wrapped by `PgConnection`) | [GitHub](https://github.com/psycopg/psycopg) · [PyPI](https://pypi.org/project/psycopg/) | https://www.psycopg.org/psycopg3/docs/ |
| L6 | **psycopg-pool** | 3.3.1 | LGPL-3.0-only | Python ≥3.10 | Connection pool (2–10 connections per server copy, 10 s wait limit) | `server/db.py` (`get_pool`) | [GitHub](https://github.com/psycopg/psycopg) · [PyPI](https://pypi.org/project/psycopg-pool/) | https://www.psycopg.org/psycopg3/docs/advanced/pool.html |
| L7 | **cryptography** | 50.0.2 | Apache-2.0 OR BSD-3-Clause | Python ≥3.9 (Rust/OpenSSL) | RSA-SHA256 verification of AzamPay payment callbacks; RSA backend for PyJWT | `server/payments.py` (`_verify_rsa_signature`) | [GitHub](https://github.com/pyca/cryptography) · [PyPI](https://pypi.org/project/cryptography/) | https://cryptography.io/ |
| L8 | **PyJWT** | 2.15.1 | MIT | Python ≥3.9 | Fetches Google's signing keys and verifies Google ID tokens (signature, audience, issuer, expiry) | `server/routers/auth.py` (`_verify_google_id_token`) | [GitHub](https://github.com/jpadilla/pyjwt) · [PyPI](https://pypi.org/project/PyJWT/) | https://pyjwt.readthedocs.io/ |
| L9 | **python-dotenv** | 1.2.3 | BSD-3-Clause | Python ≥3.10 | Loads settings and secrets from `.env` in development | `server/config.py` | [GitHub](https://github.com/theskumar/python-dotenv) · [PyPI](https://pypi.org/project/python-dotenv/) | GitHub README |
| L10 | **python-multipart** | 0.0.32 | Apache-2.0 | Python ≥3.11 | Parses multipart uploads (vendor CSV catalogue import) | `server/routers/vendor.py` (`UploadFile`) | [GitHub](https://github.com/Kludex/python-multipart) · [PyPI](https://pypi.org/project/python-multipart/) | https://kludex.github.io/python-multipart/ |
| L11 | **HTTPX** (tests only) | 0.28.1 | BSD-3-Clause | Python ≥3.10 | Transport behind FastAPI's `TestClient` in the test suites | `tests/` | [GitHub](https://github.com/encode/httpx) · [PyPI](https://pypi.org/project/httpx/) | https://www.python-httpx.org/ |

The browser also loads two published assets: the **Google Identity Services**
script (the "Continue with Google" button, loaded from Google as Google
requires) and the **Plus Jakarta Sans / JetBrains Mono** fonts from Google
Fonts (SIL OFL 1.1). There are no other third-party JavaScript or CSS
libraries; the frontend is plain ES modules with no build step.

## 2. Reused service components

| # | Service | Provided interface used | Called by | Documentation |
|---|---|---|---|---|
| S1 | **Supabase PostgreSQL** | PostgreSQL wire protocol through the Session Pooler (`DATABASE_URL`) | Data Access Layer via psycopg | https://supabase.com/docs/guides/database/connecting-to-postgres |
| S2 | **Resend** | `POST https://api.resend.com/emails` (JSON `from`, `to`, `subject`, `html`; Bearer API key) | Email Adapter | https://resend.com/docs/api-reference/emails/send-email |
| S3 | **Google Identity** | Google Identity Services button → RS256 ID token; public keys at `https://www.googleapis.com/oauth2/v3/certs` | Web client, then Identity & Access (PyJWT) | https://developers.google.com/identity/gsi/web |
| S4 | **AzamPay** | `POST …/AppRegistration/GenerateToken`, `POST …/azampay/mno/checkout`, `GET …/azampay/v1/public-key`, and AzamPay's callback to `POST /api/payments/azampay/callback` | Payment Gateway Adapter | https://developerdocs.azampay.co.tz/ |
| S5 | **Pesapal (API 3.0)** | `POST /api/Auth/RequestToken`, `POST /api/URLSetup/RegisterIPN`, `POST /api/Transactions/SubmitOrderRequest` (returns the hosted-page `redirect_url`), `GET /api/Transactions/GetTransactionStatus`, and Pesapal's IPN to `GET /api/payments/pesapal/ipn`. Sandbox host `cybqa.pesapal.com/pesapalv3`, live host `pay.pesapal.com/v3` | Payment Gateway Adapter | https://developer.pesapal.com/how-to-integrate/e-commerce/api-30-json/api-reference |

The application is hosted on **Render** (free web service, Docker image built
from this repository) at https://agiza-nyumbani.onrender.com. Render is a
platform rather than a component the code calls, so it is not in the diagram.

## 3. Original components

Grouped into the components shown in the
[component diagram](diagrams/component-diagram.svg). "Provides" is the
interface other parts use; "Requires" is what the component calls.

| Component | Files | Provides | Requires |
|---|---|---|---|
| **Web Client (SPA)** | `index.html`, `static/js/**` | The user interface in English and Kiswahili for customers, vendors, drivers and admins | REST API (JSON over HTTPS), Google Identity Services script |
| **REST API routers** | `server/routers/*.py` (13 routers, 81 operations) | `/api/auth`, `/api/catalog`, `/api/cart`, `/api/checkout`, `/api/orders`, `/api/bookings`, `/api/vendor`, `/api/delivery`, `/api/admin`, `/api/notifications`, `/api/payments`, `/api/config`, `/api/health`; described live at `/api/docs` | FastAPI, Pydantic models, Identity & Access, Data Access, Payment Orchestration, Email Adapter |
| **Identity & Access** | `server/security.py`, `server/routers/auth.py` | `hash_password`/`verify_password` (PBKDF2-SHA256, 150,000 rounds), sessions in HttpOnly cookies, login lockout, rate limits, e-mail codes, FastAPI guards `get_current_user`, `require_admin`, `require_approved_vendor`, `require_approved_driver` | Data Access, Email Adapter, PyJWT + cryptography (Google tokens) |
| **Payment Orchestration** | `server/payment_flow.py` | `send_payment_prompt`, `start_hosted_checkout`, `sync_hosted_intent`, `complete_intent`, `fail_intent`, `expire_stale_intents`, `finalize_new_order`, `mark_cod_paid_if_due` (only `start_hosted_checkout` commits, after the order is safely stored; otherwise the caller owns the transaction) | Payment Gateway Adapter (`MobileMoneyGateway`, `HostedCheckoutGateway`), Data Access |
| **Payment Gateway Adapter** | `server/payments.py` | `get_gateway()` returning an `InstantPaymentGateway` (sandbox: `charge`, `refund`) a `MobileMoneyGateway` (AzamPay: `initiate_mno`, `verify_callback`) or a `HostedCheckoutGateway` (Pesapal: `start_checkout`, `get_status`, `ipn_id`); errors `PaymentGatewayError(definitive)` and `PaymentNotConfiguredError` | AzamPay API, Pesapal API, cryptography |
| **Email Adapter** | `server/email_service.py` | `send_otp_email`, `send_password_reset_email`; raises `EmailSendError` | Resend API (log-only fallback in development) |
| **Data Access Layer** | `server/db.py` | `PgConnection` (`execute`, `executemany`, `executescript`, `commit`, `rollback`), `get_pool`, `connect`, `database_is_reachable`, schema and seed, nearest-driver query | psycopg, psycopg-pool, PostgreSQL (Supabase) |
| **Configuration** | `server/config.py` | `settings` (every tunable comes from environment variables) | python-dotenv |

## 4. How the reused components were selected

### Criteria

The four criteria come from the brief. A licence that allows commercial use
without opening our own code was a pass/fail gate before scoring.

| Criterion | What was checked | Weight |
|---|---|---|
| **Compatibility** | Runs on CPython 3.12 (Docker) and 3.14 (development); fits the other choices (ASGI, PostgreSQL, the no-build frontend); no compiler needed in the slim image | 30% |
| **Reliability** | Age and release history, production-stable classification, size of the user community | 25% |
| **Maintainability** | Recent releases and commits, official documentation, small surface we depend on | 25% |
| **Reusability** | General-purpose, stable public API, installed by declaration (no copied code), replaceable behind one of our adapters | 20% |

### Evidence for the chosen libraries (PyPI and GitHub, 2026-12-07)

| Component | First release | Releases | GitHub stars | Last release | PyPI status |
|---|---|---|---|---|---|
| FastAPI | 2018 | 373 | ≈105,000 | 2026-12-05 | Beta (0.x) |
| Starlette | 2018 | 206 | ≈12,900 | 2026-10-24 | Alpha label (1.x) |
| Uvicorn | 2017 | 206 | ≈11,300 | 2026-12-07 | Beta |
| Pydantic | 2017 | 212 | ≈29,900 | 2026-11-19 | Production/Stable |
| psycopg 3 | 2021 (successor of psycopg2) | 66 | ≈2,500 | 2026-11-12 | Production/Stable |
| cryptography | 2014 | 162 | ≈7,900 | 2026-12-04 | Production/Stable |
| PyJWT | 2011 | 58 | ≈5,700 | 2026-09-28 | Production/Stable |
| python-dotenv | 2014 | 52 | ≈8,900 | 2026-10-01 | Production/Stable |
| python-multipart | 2013 | 34 | ≈540 | 2026-11-16 | Production/Stable |

None of the repositories is archived, and all had commits in the four weeks
before the check. The weak points are FastAPI, Uvicorn and Starlette still
labelling themselves Beta or Alpha, and FastAPI's fast release pace. That is
why every version is now pinned and upgrades are deliberate (bump, run the
tests, commit).

### Alternatives compared

This comparison was written in December 2026, looking back at the choices
already in the code. Scores are 1–5 per criterion, weighted as above; they are
the author's judgement, backed by the reasons given. The per-criterion scores
are in section 4 of the [technical report](Agiza-Nyumbani-Technical-Report.pdf).

| Role | Chosen (score) | Main alternative (score) | Deciding reasons |
|---|---|---|---|
| Web framework | **FastAPI** (4.6) | Flask (3.7), Django (3.2) | Validation (Pydantic) and OpenAPI documentation built in, so the API documents its own interfaces; ASGI. Flask needs extensions for both. Django brings an ORM and admin we do not use, since the app uses its own SQL. |
| PostgreSQL driver | **psycopg 3 + pool** (4.6) | asyncpg (3.4), psycopg2 (3.5) | Synchronous API that fits the existing code, a separate maintained pool, binary wheels (no compiler). asyncpg would mean rewriting every route as async with different placeholders. psycopg2 is the previous generation. |
| Request validation | **Pydantic** (4.8) | hand-written checks (1.9) | Native to FastAPI; declarative models double as interface documentation. |
| Token verification | **PyJWT** (4.4) | google-auth (3.8) | Small library that already uses our cryptography package; `PyJWKClient` handles Google's key download and caching. google-auth is Google's official client but brings a larger dependency set for one function. |
| Cryptography | **cryptography** (4.8) | PyCryptodome (3.9) | One library serves both AzamPay signature checks and PyJWT's RS256; maintained by the Python Cryptographic Authority. |
| Configuration | **python-dotenv** (4.4) | pydantic-settings (4.0) | One function (`load_dotenv`); settings stay plain environment variables that every host supports. |
| E-mail | **Resend** (4.4) | SMTP through a mailbox provider (3.0) | One JSON API call, sending from our own verified domain, free allowance enough for verification codes. SMTP would keep a mailbox password on the server and gives no delivery API. |
| Mobile money | **AzamPay** (4.2) | Pesapal (3.9) | One API for the five Tanzanian wallets (M-Pesa, Mixx by Yas, Airtel Money, HaloPesa, AzamPesa); signed callbacks. Pesapal (hosted checkout, also cards) was the main alternative; because it publishes sandbox keys anyone can use, it was later integrated as a second gateway and runs payments on the hosted system while AzamPay's merchant credentials are pending. |
| Database host | **Supabase** (4.2) | Neon (4.2), self-hosted PostgreSQL (2.8) | Managed PostgreSQL with a free tier and a connection pooler; Neon was equivalent. Self-hosting would add operations work. The free tier pauses after 7 days idle, a known limitation. |

## 5. Version and change policy

- Exact versions live in `requirements.txt` (runtime) and
  `requirements-dev.txt` (adds HTTPX for the tests).
- To upgrade a component: change its version, run all four test suites
  (see [testing.md](testing.md)), then commit the change on its own.
- Each reused component is reached through one original adapter
  (`PgConnection`, the Payment Gateway Adapter, the Email Adapter, the
  Google-token function), so replacing a component touches one file.
