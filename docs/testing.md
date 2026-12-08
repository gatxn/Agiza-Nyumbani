# Testing

Five suites check that the reused components and the original components
work together. They are plain Python scripts (no test framework needed beyond
`requirements-dev.txt`); each prints one line per check and a total.

| Suite | Command | Needs | Checks | What it proves |
|---|---|---|---|---|
| Component contracts | `python tests/test_component_contracts.py` | nothing | 35 | Each original component keeps its interface, and failures of the reused components surface as documented errors |
| AzamPay adapter (unit) | `python tests/test_azampay_unit.py` | nothing | 48 | Phone and amount rules, token caching, RSA signature checks through `cryptography` |
| Payment flow (integration) | `python tests/test_azampay_flow.py` | `DATABASE_URL` | 112 | The whole mobile-money lifecycle through the real app, PostgreSQL and `cryptography`, with AzamPay's HTTP API replaced by a fake |
| End-to-end (integration) | `python tests/test_integration.py` | `DATABASE_URL` | 41 | Sign-up with e-mailed code, catalogue, cart, checkout, bookings, vendor and admin rules, e-mail outage |
| Pesapal flow (integration) | `python tests/test_pesapal_flow.py` | `DATABASE_URL` | 28 | Hosted checkout through Pesapal: redirect, payment notification (IPN), status polling, failure, wrong amount, bookings; Pesapal's HTTP API replaced by a fake |

The three database suites create a private PostgreSQL schema (`azp_test`,
`it_test`, `pp_test`), build a fresh copy of the tables and seed data inside it, and drop
only that schema at the end, so they are safe to run against the project's
real database.

## Recorded results

| Suite | Result | Recorded | Evidence |
|---|---|---|---|
| Component contracts | **35 / 35 passed** | 2026-12-08, fresh virtual environment | [evidence/03-component-contract-tests.txt](evidence/03-component-contract-tests.txt) |
| AzamPay adapter (unit) | **48 / 48 passed** | 2026-12-08, fresh virtual environment | [evidence/04-azampay-unit-tests.txt](evidence/04-azampay-unit-tests.txt) |
| Payment flow | **112 / 112 passed** | 2026-12-08, fresh virtual environment, Supabase | [evidence/05-payment-flow-tests.txt](evidence/05-payment-flow-tests.txt) |
| End-to-end | **41 / 41 passed** | 2026-12-08, fresh virtual environment, Supabase | [evidence/06-end-to-end-tests.txt](evidence/06-end-to-end-tests.txt) |
| Pesapal flow | **28 / 28 passed** | 2026-12-08, Supabase | [evidence/07-pesapal-flow-tests.txt](evidence/07-pesapal-flow-tests.txt) |

Total: **264 / 264 checks passed.**

Installation evidence: [evidence/01-install-log.txt](evidence/01-install-log.txt)
and [evidence/02-pip-freeze.txt](evidence/02-pip-freeze.txt).

## Integration test cases

Each case names the component boundary it crosses. "Actual" is the recorded
outcome; all listed cases passed in the runs above.

| ID | Components involved | Precondition | Input | Expected result |
|---|---|---|---|---|
| IT-01 | Browser API → FastAPI → Pydantic → Payment Orchestration → Data Access/psycopg → Gateway Adapter | Customer signed in, cart filled, AzamPay configured (fake HTTP) | `POST /api/checkout` with network `Mpesa`, phone `0712 345 678` | 201; orders "awaiting payment"; stock reserved; phone masked in the reply; gateway called once with a whole-shilling amount |
| IT-02 | AzamPay callback → Payments API → Gateway Adapter (password check) → Orchestration → PostgreSQL | IT-01 done | Callback with wrong password, then none, then the right one, then a duplicate | 401, 401, 200 `paid`, then 200 `already_paid` with no duplicate delivery or notification |
| IT-03 | Callback → Gateway Adapter → **cryptography** (RSA-SHA256) → PostgreSQL | AzamPay public key available (test key) | RSA-signed callback; the same callback with the reference changed | 200 `paid`; then **401**, nothing changes |
| IT-04 | Pydantic + checkout rules, before the gateway | Signed-in customer | Invalid phone, unknown network, card payment, amount over TZS 5,000,000 | All **422**; gateway never called; nothing reserved |
| IT-05 | Gateway Adapter → `PaymentGatewayError(definitive)` → REST API | AzamPay fake refuses, then times out | Checkout | **502** with a safe message and the reservation undone; then 201 with the payment left pending |
| IT-06 | `get_gateway()` with missing credentials | `PAYMENT_PROVIDER=azampay`, no client id | Checkout | **503**, no silent fallback to the sandbox |
| IT-07 | Identity & Access → Email Adapter → PostgreSQL | Fresh database schema | Register, wrong code, correct code | 201 without a session; wrong code 400; correct code signs in |
| IT-08 | Identity & Access → Email Adapter, with Resend failing | E-mail adapter raises `EmailSendError` | Register, then "resend code" | Account still created (201); resend answers **503**, no crash |
| PP-01 | Browser API → checkout → Orchestration → **Pesapal adapter** (token, IPN registration, order) → PostgreSQL | `PAYMENT_PROVIDER=pesapal`, fake Pesapal HTTP | `POST /api/checkout` with `pesapal`; then with `card` | 201 with Pesapal's `redirectUrl`; orders awaiting payment, stock reserved; IPN URL registered once under `PUBLIC_BASE_URL`; order sent with our intent id and a whole-shilling amount; return URL `/?payment_intent=<id>`. Card: **422** |
| PP-02 | Pesapal IPN → Payments API → Pesapal adapter (`get_status`) → Orchestration → PostgreSQL | PP-01 done | IPN while unpaid; IPN naming another tracking id; IPN after payment; the same IPN again | Acknowledged and still pending; nothing changes; paid with Pesapal's confirmation code and one delivery; no duplicate |
| PP-03 | Pesapal adapter → Orchestration on bad outcomes | New checkout | Status `failed`; amount differs from the order; Pesapal refuses the order | Orders cancelled, stock and cart restored; not marked paid; **502** and reservation undone |
| PP-04 | `get_gateway()` and IPN endpoint on bad configuration or input | No consumer key; unknown reference | Checkout; IPN for an unknown payment | **503** (no silent fallback); IPN acknowledged and ignored |
| PP-05 | Bookings API → Orchestration → Pesapal adapter; status polling on return | Confirmed booking | `POST /api/bookings/{id}/pay`; `GET /api/payments/intents/{id}` after Pesapal confirms | Redirect returned; booking marked paid; polling asks Pesapal directly and marks paid even before the IPN |
| CT-01 | REST API → psycopg-pool → PostgreSQL unreachable | `DATABASE_URL` points at a closed port | `GET /api/auth/me` | **503** "database temporarily unavailable" with `Retry-After`, within the 2 s pool timeout |
| CT-02 | `/api/health` → Data Access | Same as CT-01 | `GET /api/health` | **503**, `database: unavailable`; other components still reported |
| CT-03 | Identity & Access → **PyJWT** + cryptography → Google keys | Google keys served by a fake opener | Valid token; token signed by another key; wrong audience; expired; wrong issuer; unknown key id; unverified e-mail | 200 for the valid token, **401** for each bad one |
| CT-04 | Identity & Access → PyJWT → Google unreachable | Key download fails | Any token | **503** "Could not reach Google identity service" |
| CT-05 | FastAPI + Pydantic → API error contract | Any | `POST /api/auth/login` with a missing field | **422**, one readable sentence plus Pydantic's error list |
| CT-06 | Email Adapter → Resend | Resend unreachable / rejects | Send a code | `EmailSendError` naming the cause (no crash) |
| CT-07 | Data Access → psycopg | Fake connection | `execute("… ? …")`, `executescript`, commit, rollback | `?` translated to `%s`; one statement per `;`; calls delegated |

IT cases come from `tests/test_azampay_flow.py` and `tests/test_integration.py`;
PP cases from `tests/test_pesapal_flow.py`; CT cases from
`tests/test_component_contracts.py`.

## How failures are handled across component boundaries

| Failing component | What the user or caller gets | Where |
|---|---|---|
| PostgreSQL unreachable mid-request | 503 + `Retry-After: 30` after at most `DB_POOL_TIMEOUT` (10 s; 2 s in the test) | `server/main.py` handler for `psycopg.OperationalError` / `PoolTimeout` |
| PostgreSQL unreachable at start-up | A clear log message naming `DATABASE_URL` and the database host, exit code 1 | `server/main.py` |
| Invalid input | 422 with a readable sentence and the machine-readable list | `server/main.py` handler for `RequestValidationError` |
| AzamPay refuses | 502, reservation undone, customer can retry | `server/payments.py`, `server/payment_flow.py` |
| AzamPay times out or returns 5xx | Payment left pending (the prompt may still reach the phone), resolved by callback or expiry | `PaymentGatewayError(definitive=False)` |
| AzamPay not configured | 503, never a silent switch to the sandbox | `get_gateway()` |
| Forged callback | 401, nothing changes | `server/routers/payments.py` |
| Pesapal refuses the order | 502, reservation undone | `server/payment_flow.py` (`start_hosted_checkout`) |
| Pesapal not configured (keys or `PUBLIC_BASE_URL` missing) | 503, never a silent switch to the sandbox | `get_gateway()` |
| Pesapal IPN for an unknown payment or another tracking id | Acknowledged, nothing changes; only Pesapal's own status call can mark a payment paid | `server/routers/payments.py` |
| Resend fails during sign-up | Account still created; the user can ask for a new code | `server/routers/auth.py` |
| Resend fails on "resend code" | 503 "Could not send the verification email" | `server/routers/auth.py` |
| Google unreachable or not configured | 503; a bad token is 401 | `server/routers/auth.py` |
| Any other error | 500 "Internal server error." with the details only in the server log | `server/main.py` |

## Known limits of the tests

- AzamPay's and Pesapal's HTTP APIs are replaced by fakes in the flow tests.
  The tests prove our adapters and everything behind them. Pesapal's real
  sandbox was also called directly (token, IPN registration and order creation
  succeeded); AzamPay is waiting on merchant credentials.
- Google sign-in is tested with locally generated keys, not against a real
  Google account.
- No load or performance tests exist yet.
