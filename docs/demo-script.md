# Demo script (about 15 minutes)

A walkthrough of Agiza Nyumbani that shows each reused component doing its
job and the original components connecting them. It runs locally; nothing
needs to be deployed.

## Before the demo (day before)

1. **Database:** open the Supabase dashboard and make sure the project is
   running (free projects pause after 7 days without traffic; click
   *Restore*). Then run `python tests/test_azampay_flow.py` once — if it
   connects, the database is ready.
2. **Install:** `pip install -r requirements-dev.txt` (exact versions).
3. **Settings in `.env`:** `DATABASE_URL` (Supabase Session Pooler string),
   `PAYMENT_PROVIDER=sandbox`. Optional: `GOOGLE_CLIENT_ID` with
   `http://127.0.0.1:5500` as an authorised origin, and `RESEND_API_KEY` to send
   real e-mail. Without the key the verification code appears in the server
   log, which is fine for a demo.
4. **Rehearse once** and keep a screen recording as a backup.

## The walkthrough

| Time | Show | Say which component is working |
|---|---|---|
| 0:00 | The [component diagram](diagrams/component-diagram.svg) | "Teal is ours, amber is installed from PyPI, blue are hosted services. Every reused part is reached through one adapter of ours." |
| 1:00 | Terminal: `python -m server.main` | **python-dotenv** loads `.env`; **psycopg** connects to **Supabase**; the **Data Access Layer** creates or checks the schema; **Uvicorn** starts serving the **FastAPI** app. |
| 2:00 | Browser: `http://127.0.0.1:5500/api/health` | Our health probe runs `SELECT 1` through psycopg-pool and reports each component (database, e-mail, Google, payments). |
| 3:00 | Browser: `/api/docs` | **FastAPI** generates this documentation from our routers; the request models are **Pydantic** classes, so the API documents its own interfaces. Try `POST /api/auth/login` with an empty body: **422** with a readable message. |
| 4:30 | Sign up a new customer | **Identity & Access** hashes the password (PBKDF2) and asks the **Email Adapter** to send a code; the adapter calls **Resend** (or logs the code). Enter the code: the session cookie is set. |
| 6:00 | (If configured) Continue with Google | The **Google Identity Services** button returns an ID token; our server checks it with **PyJWT** and **cryptography** against Google's public keys. |
| 7:00 | Browse, add products from two vendors, check out with cash on delivery | Server-side totals; one checkout splits into one order per vendor; the **Data Access Layer** writes the orders in one transaction. Show the rows in the Supabase table editor. |
| 9:00 | Run `python tests/test_azampay_unit.py` and point at the signature checks | The **Payment Gateway Adapter** verifies AzamPay callbacks with **cryptography** (RSA-SHA256); a tampered callback is refused. |
| 10:00 | Show the [payment sequence diagram](diagrams/payment-sequence.svg) | How a mobile-money payment works: prompt to the phone, verified callback, only then "paid". |
| 11:00 | Sign in as the vendor (seed account), confirm a booking; sign in as admin, approve the pending vendor | The routers enforce roles through the **Identity & Access** guards; the pending vendor's listings appear only after approval. |
| 12:30 | Failure demo: run `python tests/test_component_contracts.py` | Shows the database outage (503 within 2 s), Resend down, Google unreachable and bad tokens, each answered with a clear error instead of a crash. |
| 14:00 | Open [components.md](components.md) and [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) | Versions are pinned, every licence is recorded (psycopg is LGPL, used unmodified), and the integration challenges we solved. |

## Questions to expect

- *Why FastAPI instead of Flask or Django?* Validation and API documentation
  come built in; see the comparison in [components.md](components.md).
- *Is AzamPay tested for real?* The adapter and everything behind it are
  tested with AzamPay's HTTP API faked; a real sandbox payment is the last
  step before going live.
- *What happens if the database goes down?* Requests get 503 within the pool
  timeout and `/api/health` turns red; nothing hangs.
