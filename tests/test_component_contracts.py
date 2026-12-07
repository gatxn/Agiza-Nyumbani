"""Component contract tests: no real database, no network, no credentials.

Each section checks one boundary between an original component and a reused
one: that the original component still provides the interface the rest of
the system relies on, and that a failure of the reused component surfaces as
the documented error instead of a crash.

  1. Data access (PgConnection over psycopg)
  2. Payment gateway interfaces (SandboxGateway / AzamPayGateway)
  3. Email adapter over the Resend HTTP API
  4. Google sign-in over PyJWT + cryptography
  5. API error contract: FastAPI + Pydantic validation (422)
  6. Database outage: psycopg / psycopg-pool -> 503 and /api/health

The database used here is a deliberately unreachable address, so section 6
exercises the real psycopg-pool timeout path. Safe to run anywhere:

    python tests/test_component_contracts.py
"""

import io
import json
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
# Never the real database: nothing listens on port 1. Set before the app
# loads .env (python-dotenv does not override variables that already exist).
os.environ["DATABASE_URL"] = "postgresql://contract_test@127.0.0.1:1/none?connect_timeout=1"
os.environ["DB_POOL_TIMEOUT"] = "2"

RESULTS = []


def check(name, cond, extra=""):
    RESULTS.append(bool(cond))
    print(f"[{'PASS' if cond else 'FAIL'}] {name} {extra}".rstrip())
    return bool(cond)


class patched:
    """Temporarily replace an attribute (tiny stand-in for unittest.mock)."""

    def __init__(self, target, name, value):
        self.target, self.name, self.value = target, name, value

    def __enter__(self):
        self.old = getattr(self.target, self.name)
        setattr(self.target, self.name, self.value)

    def __exit__(self, *exc):
        setattr(self.target, self.name, self.old)


# --------------------------------------------------------------------------
# 1. Data access component: PgConnection
# --------------------------------------------------------------------------

def test_data_access():
    from server.db import PgConnection

    class FakeCursor:
        def __init__(self, log):
            self.log = log

        def execute(self, sql, params=()):
            self.log.append(("execute", sql, tuple(params)))

        def executemany(self, sql, rows):
            self.log.append(("executemany", sql, len(rows)))

    class FakeRaw:
        def __init__(self):
            self.log, self.row_factory = [], None

        def cursor(self):
            return FakeCursor(self.log)

        def commit(self):
            self.log.append(("commit",))

        def rollback(self):
            self.log.append(("rollback",))

    raw = FakeRaw()
    conn = PgConnection(raw)
    check("PgConnection installs psycopg's dict_row factory", raw.row_factory is not None
          and raw.row_factory.__name__ == "dict_row")
    conn.execute("SELECT * FROM users WHERE id = ? AND role = ?", ("u1", "ADMIN"))
    check("'?' placeholders are translated to psycopg's '%s'",
          raw.log[-1] == ("execute", "SELECT * FROM users WHERE id = %s AND role = %s", ("u1", "ADMIN")), str(raw.log[-1]))
    conn.executemany("INSERT INTO t VALUES (?, ?)", [(1, 2), (3, 4)])
    check("executemany translates placeholders and passes every row",
          raw.log[-1] == ("executemany", "INSERT INTO t VALUES (%s, %s)", 2))
    raw.log.clear()
    conn.executescript("CREATE TABLE a (x INT); CREATE TABLE b (y INT);\n")
    check("executescript runs each ';'-separated statement once",
          [e[1] for e in raw.log] == ["CREATE TABLE a (x INT)", "CREATE TABLE b (y INT)"], str(raw.log))
    conn.commit()
    conn.rollback()
    check("commit and rollback are delegated to psycopg", raw.log[-2:] == [("commit",), ("rollback",)])


# --------------------------------------------------------------------------
# 2. Payment gateway interfaces
# --------------------------------------------------------------------------

def test_payment_interfaces():
    from server import payments
    from server.config import settings

    sandbox, azampay = payments.SandboxGateway(), payments.AzamPayGateway()
    check("SandboxGateway provides InstantPaymentGateway", isinstance(sandbox, payments.InstantPaymentGateway))
    check("AzamPayGateway provides MobileMoneyGateway", isinstance(azampay, payments.MobileMoneyGateway))
    check("the two gateway kinds are told apart by async_flow", sandbox.async_flow is False and azampay.async_flow is True)
    result = sandbox.charge(1000, "TZS", {"id": "u1"}, "ORD-1")
    check("sandbox charge returns a paid PaymentResult with a reference",
          result.success and result.status == "paid" and result.reference.startswith("SANDBOX-"))

    saved = (settings.payment_provider, settings.azampay_client_id)
    try:
        settings.payment_provider, settings.azampay_client_id = "azampay", ""
        try:
            payments.get_gateway()
            refused = False
        except payments.PaymentNotConfiguredError:
            refused = True
        check("AzamPay without credentials raises PaymentNotConfiguredError (no silent sandbox fallback)", refused)
        settings.payment_provider = "sandbox"
        check("get_gateway() returns the sandbox in development", isinstance(payments.get_gateway(), payments.SandboxGateway))
    finally:
        settings.payment_provider, settings.azampay_client_id = saved


# --------------------------------------------------------------------------
# 3. Email adapter over Resend
# --------------------------------------------------------------------------

def test_email_adapter():
    from server import email_service
    from server.config import settings

    saved_key = settings.resend_api_key
    try:
        settings.resend_api_key = ""
        email_service.send_otp_email("dev@example.com", "Dev", "123456")
        check("without RESEND_API_KEY the code is logged and nothing is raised", True)

        settings.resend_api_key = "re_contract_test"
        sent = {}

        class Ok(io.BytesIO):
            status = 200

        def fake_ok(req, timeout=10):
            sent.update(url=req.full_url, auth=req.headers.get("Authorization"), body=json.loads(req.data))
            return Ok(b"{}")

        with patched(urllib.request, "urlopen", fake_ok):
            email_service.send_otp_email("user@example.com", "Neema", "654321")
        check("OTP email is POSTed to Resend's /emails endpoint with a Bearer key",
              sent.get("url") == email_service.RESEND_API_URL and sent.get("auth") == "Bearer re_contract_test")
        check("the request body carries recipient, subject and the code",
              sent["body"]["to"] == ["user@example.com"] and "654321" in sent["body"]["html"])

        def unreachable(req, timeout=10):
            raise urllib.error.URLError("network down")

        with patched(urllib.request, "urlopen", unreachable):
            try:
                email_service.send_otp_email("user@example.com", "Neema", "654321")
                raised = None
            except email_service.EmailSendError as exc:
                raised = str(exc)
        check("Resend unreachable -> EmailSendError (not a crash)", raised is not None and "Could not reach Resend" in raised, str(raised))

        def rejected(req, timeout=10):
            raise urllib.error.HTTPError(req.full_url, 422, "Unprocessable", {}, io.BytesIO(b'{"message":"invalid from"}'))

        with patched(urllib.request, "urlopen", rejected):
            try:
                email_service.send_password_reset_email("user@example.com", "Neema", "111111")
                raised = None
            except email_service.EmailSendError as exc:
                raised = str(exc)
        check("Resend rejection -> EmailSendError carrying the API status", raised is not None and "422" in raised, str(raised))
    finally:
        settings.resend_api_key = saved_key


# --------------------------------------------------------------------------
# 4. Google sign-in over PyJWT + cryptography
# --------------------------------------------------------------------------

def test_google_sign_in():
    import jwt
    from cryptography.hazmat.primitives.asymmetric import rsa
    from fastapi import HTTPException

    from server.config import settings
    from server.routers import auth

    client_id = "contract-test.apps.googleusercontent.com"
    google_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    attacker_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(google_key.public_key()))
    jwk.update(kid="google-key-1", alg="RS256", use="sig")
    jwks = json.dumps({"keys": [jwk]}).encode()

    def token(key=google_key, kid="google-key-1", **claims):
        body = {"iss": "https://accounts.google.com", "aud": client_id, "sub": "1234567890",
                "email": "neema@example.com", "email_verified": True, "name": "Neema Buyer",
                "iat": int(time.time()), "exp": int(time.time()) + 600}
        body.update(claims)
        return jwt.encode(body, key, algorithm="RS256", headers={"kid": kid})

    def outcome(credential):
        try:
            return 200, auth._verify_google_id_token(credential)
        except HTTPException as exc:
            return exc.status_code, exc.detail

    # PyJWKClient fetches Google's key set with urllib.request.build_opener(...)
    # .open(...); replacing build_opener keeps the test off the network while
    # PyJWT's own caching and error mapping still run for real.
    class FakeOpener:
        def __init__(self, up):
            self.up = up

        def open(self, req, timeout=None):
            if not self.up:
                raise urllib.error.URLError("unreachable")
            return io.BytesIO(jwks)

    def google_up(*handlers):
        return FakeOpener(up=True)

    def google_down(*handlers):
        return FakeOpener(up=False)

    saved = settings.google_client_id
    try:
        settings.google_client_id = ""
        check("Google sign-in not configured -> 503", outcome(token())[0] == 503)
        settings.google_client_id = client_id

        auth._google_jwk_client = None
        with patched(urllib.request, "build_opener", google_down):
            check("Google's key endpoint unreachable -> 503", outcome(token())[0] == 503, str(outcome(token())))

        auth._google_jwk_client = None
        with patched(urllib.request, "build_opener", google_up):
            status, payload = outcome(token())
            check("valid Google ID token is accepted and its claims returned",
                  status == 200 and payload["email"] == "neema@example.com", str(payload)[:80])
            check("token signed by another key -> 401", outcome(token(key=attacker_key))[0] == 401)
            check("token for another app (audience) -> 401", outcome(token(aud="someone-else"))[0] == 401)
            check("expired token -> 401", outcome(token(exp=int(time.time()) - 60, iat=int(time.time()) - 700))[0] == 401)
            check("wrong issuer -> 401", outcome(token(iss="https://evil.example"))[0] == 401)
            check("unknown key id -> 401", outcome(token(kid="not-a-google-key"))[0] == 401)
            check("unverified Google email -> 401", outcome(token(email_verified=False))[0] == 401)
            check("garbage credential -> 401", outcome("not.a.jwt")[0] == 401)
    finally:
        settings.google_client_id = saved
        auth._google_jwk_client = None


# --------------------------------------------------------------------------
# 5 + 6. API error contract and database outage, through the real FastAPI app
# --------------------------------------------------------------------------

def test_api_error_contract():
    from fastapi.testclient import TestClient

    from server import db
    from server.main import app
    from server.security import get_db

    client = TestClient(app)

    def no_db():
        yield None  # validation fails before this connection would be used

    app.dependency_overrides[get_db] = no_db
    try:
        r = client.post("/api/auth/login", json={"password": "x"})
        body = r.json()
        check("missing field -> 422 with a readable sentence", r.status_code == 422
              and isinstance(body.get("detail"), str) and "email_or_username" in body["detail"], body.get("detail", ""))
        check("Pydantic's machine-readable error list is still returned", isinstance(body.get("errors"), list) and body["errors"])
        r = client.post("/api/auth/register", json={"first_name": "A", "last_name": "B", "username": "ab",
                                                     "email": "not-an-email", "password": "short"})
        check("several invalid fields -> one 422 naming them", r.status_code == 422 and "email" in r.json()["detail"]
              and "password" in r.json()["detail"], r.json()["detail"])
    finally:
        app.dependency_overrides.clear()

    started = time.time()
    r = client.get("/api/auth/me")
    elapsed = time.time() - started
    check("database unreachable -> 503 'temporarily unavailable' (not a 500)", r.status_code == 503
          and "temporarily unavailable" in r.json()["detail"], f"status={r.status_code} after {elapsed:.1f}s")
    check("the 503 tells clients when to retry", r.headers.get("retry-after") == "30")
    check("the outage is detected within the pool timeout (2 s here)", elapsed < 6, f"{elapsed:.1f}s")

    r = client.get("/api/health")
    body = r.json()
    check("/api/health reports 503 and database 'unavailable'", r.status_code == 503
          and body["components"]["database"] == "unavailable", json.dumps(body))
    check("/api/health still reports the other components", set(body["components"]) ==
          {"database", "email", "google_sign_in", "payments"})
    check("/api/config keeps working without the database", client.get("/api/config").status_code == 200)

    if db._pool is not None:
        db._pool.close()


def main():
    for section in (test_data_access, test_payment_interfaces, test_email_adapter,
                    test_google_sign_in, test_api_error_contract):
        print(f"\n== {section.__name__} ==")
        section()
    failed = RESULTS.count(False)
    print(f"\nTOTAL: {len(RESULTS)}  PASS: {len(RESULTS) - failed}  FAIL: {failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
