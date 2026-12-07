"""Unit tests for the AzamPay gateway helpers. No database and no network.

Run: python tests/test_azampay_unit.py
"""

import base64
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("DATABASE_URL", "postgresql://x:y@localhost/z")

from cryptography.hazmat.primitives import hashes, serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import padding, rsa  # noqa: E402

from server import payments  # noqa: E402
from server.config import settings  # noqa: E402

RESULTS = []

# Unit tests must never touch the network. Individual tests install their own fakes.
payments._http_json = lambda *a, **k: (503, {})


def check(name, cond, extra=""):
    RESULTS.append(cond)
    print(f"[{'PASS' if cond else 'FAIL'}] {name} {extra}")


# --- phone numbers -----------------------------------------------------------
for raw, expected in [
    ("0712 345 678", "255712345678"), ("+255 712 345 678", "255712345678"), ("255712345678", "255712345678"),
    ("712345678", "255712345678"), ("0621-234-567", "255621234567"), ("(0754) 111 222", "255754111222"),
    ("0112345678", None), ("12345", None), ("", None), (None, None), ("0712345678abc", None), ("255812345678", None),
]:
    check(f"normalize_msisdn({raw!r})", payments.normalize_msisdn(raw) == expected,
          f"got {payments.normalize_msisdn(raw)!r}")
check("mask hides middle digits", payments.mask_msisdn("255712345678") == "255******678")

# --- amounts -----------------------------------------------------------------
check("whole_tzs rounds half up", payments.whole_tzs(100.5) == 101 and payments.whole_tzs(100.49) == 100)
check("whole_tzs integer passthrough", payments.whole_tzs(26250.0) == 26250)

# --- status classification ---------------------------------------------------
check("success statuses", all(payments.classify_status(s) == "success" for s in ("success", "Success", "COMPLETED")))
check("failure statuses", all(payments.classify_status(s) == "failed" for s in ("failure", "Failed", "declined", "cancelled")))
check("unknown status is not treated as success or failure",
      payments.classify_status("pending") == "unknown" and payments.classify_status(None) == "unknown")

# --- token expiry parsing ----------------------------------------------------
now = time.time()
check("expiry ISO future", abs(payments._parse_expiry("2999-01-01T00:00:00Z", now) - (now + 3600)) < 1)
check("expiry unreadable falls back to 5 min", abs(payments._parse_expiry("garbage", now) - (now + 300)) < 1)
check("expiry in the past falls back to 5 min", abs(payments._parse_expiry("2001-01-01T00:00:00Z", now) - (now + 300)) < 1)
check("expiry numeric seconds-from-now", abs(payments._parse_expiry(1800, now) - (now + 1800)) < 1)

# --- RSA signature verification ----------------------------------------------
key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
pem = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


def sign(message: str) -> str:
    return base64.b64encode(key.sign(message.encode(), padding.PKCS1v15(), hashes.SHA256())).decode()


msg = "PI-REFpi-abc123successMpesa"
check("valid signature accepted", payments._verify_rsa_signature(pem, msg, sign(msg)))
check("signature over different data rejected", not payments._verify_rsa_signature(pem, msg + "x", sign(msg)))
check("garbage signature rejected", not payments._verify_rsa_signature(pem, msg, "not-base64!!"))
other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
forged = base64.b64encode(other.sign(msg.encode(), padding.PKCS1v15(), hashes.SHA256())).decode()
check("signature from a different key rejected", not payments._verify_rsa_signature(pem, msg, forged))
bare = "".join(pem.strip().splitlines()[1:-1])
check("bare base64 key body is wrapped and parsed", payments._extract_pem(bare).startswith("-----BEGIN PUBLIC KEY-----"))


# --- callback verification through the gateway -------------------------------
gw = payments.AzamPayGateway()
payments._pubkey_cache["key"], payments._pubkey_cache["fetched_at"] = pem, time.time()
settings.azampay_callback_password = ""
settings.azampay_allow_short_signature = False
payload = {"utilityref": "pi-abc123", "externalreference": "EXT1", "transactionstatus": "success", "operator": "Mpesa"}
full = "pi-abc123EXT1successMpesa"
ok, how = gw.verify_callback({**payload, "signature": sign(full)})
check("callback with valid full-format signature accepted", ok and how == "signature", how)
ok, how = gw.verify_callback({**payload, "transactionstatus": "failure", "signature": sign(full)})
check("changing the status invalidates the signature", not ok, how)
ok, how = gw.verify_callback({**payload, "signature": sign("pi-abc123EXT1")})
check("short-format signature rejected by default", not ok, how)
settings.azampay_allow_short_signature = True
ok, how = gw.verify_callback({**payload, "signature": sign("pi-abc123EXT1")})
check("short-format signature accepted only when explicitly enabled", ok, how)
settings.azampay_allow_short_signature = False
ok, how = gw.verify_callback(dict(payload))
check("callback with no signature and no password rejected", not ok, how)
settings.azampay_callback_password = "s3cret-pass"
ok, how = gw.verify_callback({**payload, "password": "s3cret-pass"})
check("matching callback password accepted", ok and how == "password", how)
ok, how = gw.verify_callback({**payload, "password": "wrong"})
check("wrong callback password rejected", not ok, how)
settings.azampay_callback_password = ""

# --- gateway selection -------------------------------------------------------
settings.payment_provider = "azampay"
settings.azampay_app_name = settings.azampay_client_id = settings.azampay_client_secret = ""
try:
    payments.get_gateway()
    check("azampay without credentials refuses (never falls back to sandbox)", False)
except payments.PaymentNotConfiguredError:
    check("azampay without credentials refuses (never falls back to sandbox)", True)
settings.azampay_app_name, settings.azampay_client_id, settings.azampay_client_secret = "app", "id", "secret"
check("azampay with credentials returns the real gateway", payments.get_gateway().name == "azampay")
settings.azampay_env = "sandbox"
check("sandbox env is test mode", payments.is_test_mode())
settings.azampay_env = "production"
check("production env is NOT test mode", not payments.is_test_mode())
cfg = payments.public_payment_config()
check("public config exposes methods but no secrets",
      cfg["paymentMethods"] == ["mobile_money", "cash_delivery"] and "secret" not in str(cfg).lower())
settings.payment_provider = "banana"
try:
    payments.get_gateway()
    check("unknown provider refuses", False)
except payments.PaymentNotConfiguredError:
    check("unknown provider refuses", True)

# --- initiate_mno with a faked HTTP layer ------------------------------------
settings.payment_provider = "azampay"
settings.azampay_env = "sandbox"
calls = []


def fake_http(method, url, headers=None, body=None, timeout=20):
    calls.append((method, url, headers or {}, body))
    if url.endswith("/AppRegistration/GenerateToken"):
        return 200, {"data": {"accessToken": "TOK123", "expire": "2999-01-01T00:00:00Z"}, "success": True}
    if url.endswith("/azampay/mno/checkout"):
        return 200, {"transactionId": "TX1", "message": "ok", "success": True}
    return 404, {}


payments._http_json = fake_http
payments._token_cache.update({"token": None, "expires_at": 0.0})
res = payments.AzamPayGateway().initiate_mno(amount=15000, external_id="pi-xyz", msisdn="255712345678", provider="Mpesa")
checkout_call = [c for c in calls if c[1].endswith("/azampay/mno/checkout")][0]
check("initiate returns the gateway transaction id", res.transaction_id == "TX1")
check("initiate sends bearer token", checkout_call[2].get("Authorization") == "Bearer TOK123")
check("initiate sends the documented body", checkout_call[3] == {
    "accountNumber": "255712345678", "amount": 15000, "currency": "TZS", "externalId": "pi-xyz", "provider": "Mpesa"})
check("sandbox env uses the sandbox hosts", "sandbox" in checkout_call[1] and "sandbox" in calls[0][1])
check("token is cached between calls", sum(1 for c in calls if c[1].endswith("GenerateToken")) == 1)

settings.azampay_api_key = "KEY9"
payments.AzamPayGateway().initiate_mno(amount=1000, external_id="pi-2", msisdn="255712345678", provider="Tigo")
check("X-API-Key sent only when configured", calls[-1][2].get("X-API-Key") == "KEY9")
settings.azampay_api_key = ""

payments._http_json = lambda *a, **k: (200, {"success": False, "message": "Invalid account"}) if a[1].endswith("checkout") \
    else (200, {"data": {"accessToken": "T", "expire": "2999-01-01T00:00:00Z"}, "success": True})
try:
    payments.AzamPayGateway().initiate_mno(amount=1000, external_id="pi-3", msisdn="255712345678", provider="Mpesa")
    check("gateway refusal raises a definitive error", False)
except payments.PaymentGatewayError as exc:
    check("gateway refusal raises a definitive error", exc.definitive and "Invalid account" not in exc.user_message)


def server_error(method, url, headers=None, body=None, timeout=20):
    if url.endswith("GenerateToken"):
        return 200, {"data": {"accessToken": "T", "expire": "2999-01-01T00:00:00Z"}, "success": True}
    return 503, {}


payments._http_json = server_error
try:
    payments.AzamPayGateway().initiate_mno(amount=1000, external_id="pi-4", msisdn="255712345678", provider="Mpesa")
    check("provider 5xx is an UNKNOWN outcome (not definitive)", False)
except payments.PaymentGatewayError as exc:
    check("provider 5xx is an UNKNOWN outcome (not definitive)", not exc.definitive)

failed = sum(1 for r in RESULTS if not r)
print(f"\n{len(RESULTS) - failed}/{len(RESULTS)} passed")
sys.exit(1 if failed else 0)
