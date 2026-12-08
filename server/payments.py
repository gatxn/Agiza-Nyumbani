"""
Payment gateway abstraction.

The marketplace never "simulates" a payment silently. There are two modes,
both visible to the user:

* ``sandbox`` (default): local development. Every charge is recorded in the
  payments ledger with provider "sandbox" and a generated reference. The
  checkout UI labels this as a test/demo transaction.
* ``azampay``: real mobile-money collections through AzamPay
  (M-Pesa, Mixx by Yas / Tigo Pesa, Airtel Money, HaloPesa, AzamPesa).
  ``AZAMPAY_ENV=sandbox`` talks to AzamPay's test environment, and
  ``AZAMPAY_ENV=production`` moves real money. If the credentials are missing
  the checkout refuses with a clear error. It never falls back to the sandbox.

Mobile-money payment is asynchronous: ``initiate_mno`` sends a payment prompt
to the customer's phone and returns immediately. AzamPay later calls our
callback endpoint (see routers/payments.py) with the result. Nothing here ever
marks an order paid. Only a verified callback does.
"""

from __future__ import annotations

import base64
import hmac
import json
import logging
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Protocol, runtime_checkable

from .config import settings

logger = logging.getLogger("agiza_nyumbani.payments")

SANDBOX_PROVIDERS = ("sandbox", "sandbox_test", "test", "local", "")

# AzamPay's documented per-transaction ceiling for mobile-money checkout.
AZAMPAY_MAX_AMOUNT = 5_000_000

# Values AzamPay accepts in the `provider` field of /azampay/mno/checkout.
MNO_PROVIDERS = ("Mpesa", "Tigo", "Airtel", "Halopesa", "Azampesa")


class PaymentNotConfiguredError(Exception):
    """Raised when a real provider is requested but not configured."""


class PaymentGatewayError(Exception):
    """A gateway call failed.

    ``definitive`` is True when the gateway clearly refused the request (so no
    money can have moved) and False when the outcome is unknown (timeout,
    network error, 5xx) and the customer may still have received a prompt.
    ``user_message`` is safe to show to customers; provider text never is.
    """

    def __init__(self, user_message: str, detail: str = "", definitive: bool = True):
        super().__init__(detail or user_message)
        self.user_message = user_message
        self.definitive = definitive


class PaymentResult:
    def __init__(self, success: bool, status: str, reference: str,
                 gateway_transaction_id: str | None, raw: dict):
        self.success = success
        self.status = status            # paid | failed | pending
        self.reference = reference
        self.gateway_transaction_id = gateway_transaction_id
        self.raw = raw


class InitiateResult:
    def __init__(self, transaction_id: str | None, message: str, raw: dict):
        self.transaction_id = transaction_id
        self.message = message
        self.raw = raw


# ---------------------------------------------------------------------------
# Provided interfaces of the payment component
#
# get_gateway() returns one of two kinds of gateway. Callers check
# `async_flow` and then use only the operations of that kind:
#   * InstantPaymentGateway (async_flow False): charge() answers immediately.
#   * MobileMoneyGateway (async_flow True): initiate_mno() sends a prompt to the
#     customer's phone; the result arrives later and is accepted only after
#     verify_callback() says the callback is authentic.
# Both report failures with PaymentGatewayError / PaymentNotConfiguredError.
# ---------------------------------------------------------------------------

class PaymentGateway(Protocol):
    name: str           # provider id stored in the payments ledger
    live: bool          # True when real money can move
    async_flow: bool    # which operation set below the gateway provides


@runtime_checkable
class InstantPaymentGateway(PaymentGateway, Protocol):
    def charge(self, amount: float, currency: str, user: dict, order_ref: str) -> PaymentResult: ...

    def refund(self, payment: dict, amount: float | None = None) -> PaymentResult: ...


@runtime_checkable
class MobileMoneyGateway(PaymentGateway, Protocol):
    def initiate_mno(self, *, amount: int, external_id: str, msisdn: str, provider: str,
                     additional: dict | None = None) -> InitiateResult: ...

    def verify_callback(self, payload: dict) -> tuple[bool, str]: ...


class HostedCheckoutResult:
    def __init__(self, tracking_id: str, redirect_url: str, raw: dict):
        self.tracking_id = tracking_id
        self.redirect_url = redirect_url
        self.raw = raw


@runtime_checkable
class HostedCheckoutGateway(PaymentGateway, Protocol):
    """The customer pays on the provider's own page (Pesapal). The provider
    then notifies us; the payment status is always read back from the
    provider (get_status), never taken from the notification itself."""

    def start_checkout(self, *, amount: float, reference: str, description: str, customer: dict,
                       callback_url: str, cancellation_url: str | None = None) -> HostedCheckoutResult: ...

    def get_status(self, tracking_id: str) -> dict: ...


# ---------------------------------------------------------------------------
# Sandbox gateway (local development only)
# ---------------------------------------------------------------------------

class SandboxGateway:
    """Local test gateway. Records the ledger entry, never touches money."""

    name = "sandbox"
    live = False
    async_flow = False

    def charge(self, amount: float, currency: str, user: dict, order_ref: str) -> PaymentResult:
        ref = f"SANDBOX-{secrets.token_hex(4).upper()}"
        return PaymentResult(
            success=True,
            status="paid",
            reference=ref,
            gateway_transaction_id=f"SANDBOX-TX-{secrets.token_hex(6).upper()}",
            raw={"provider": "sandbox", "order_ref": order_ref, "amount": amount,
                 "currency": currency, "time": datetime.now(timezone.utc).isoformat()},
        )

    def refund(self, payment: dict, amount: float | None = None) -> PaymentResult:
        return PaymentResult(
            success=True, status="refunded",
            reference=payment.get("reference", ""),
            gateway_transaction_id=payment.get("gateway_transaction_id"),
            raw={"provider": "sandbox", "refunded_at": datetime.now(timezone.utc).isoformat()},
        )


# ---------------------------------------------------------------------------
# Small helpers shared by the checkout and callback code
# ---------------------------------------------------------------------------

def normalize_msisdn(raw: str | None) -> str | None:
    """Tanzanian mobile number -> 255XXXXXXXXX (no plus, no spaces), or None."""
    digits = re.sub(r"[\s\-().+]", "", raw or "")
    if not digits.isdigit():
        return None
    if digits.startswith("255") and len(digits) == 12:
        national = digits[3:]
    elif digits.startswith("0") and len(digits) == 10:
        national = digits[1:]
    elif len(digits) == 9:
        national = digits
    else:
        return None
    if not re.fullmatch(r"[67]\d{8}", national):
        return None
    return "255" + national


def mask_msisdn(msisdn: str) -> str:
    return f"{msisdn[:3]}{'*' * 6}{msisdn[-3:]}" if len(msisdn) >= 9 else "***"


def whole_tzs(amount: float) -> int:
    """TZS has no minor unit in mobile money, so charge whole shillings."""
    return int(Decimal(str(amount)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def classify_status(value) -> str:
    """Map AzamPay's `transactionstatus` onto success / failed / unknown."""
    v = str(value or "").strip().lower()
    if v in ("success", "successful", "succeeded", "completed", "paid"):
        return "success"
    if v in ("failure", "failed", "fail", "error", "declined", "cancelled", "canceled", "rejected", "timeout"):
        return "failed"
    return "unknown"


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

def _http_json(method: str, url: str, headers: dict | None = None, body: dict | None = None,
               timeout: int = 20) -> tuple[int, object]:
    """One JSON request. Returns (status, parsed_body). Raises
    PaymentGatewayError(definitive=False) when the request itself could not be
    completed, because then the outcome is unknown."""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        # Same reason as email_service.py: some CDNs block urllib's default UA.
        "User-Agent": "Mozilla/5.0 (compatible; AgizaNyumbaniServer/1.0)",
    }
    req_headers.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=req_headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, raw = resp.status, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise PaymentGatewayError(
            "We could not reach the payment provider. If a payment prompt appears on your phone you can still approve it.",
            f"network error calling {method} {url}: {exc}", definitive=False,
        ) from exc
    try:
        parsed = json.loads(raw) if raw.strip() else {}
    except ValueError:
        parsed = raw.strip()
    return status, parsed


def _as_dict(value) -> dict:
    return value if isinstance(value, dict) else {}


# ---------------------------------------------------------------------------
# AzamPay
# ---------------------------------------------------------------------------

_token_lock = threading.Lock()
_token_cache: dict = {"token": None, "expires_at": 0.0}
_pubkey_lock = threading.Lock()
_pubkey_cache: dict = {"key": None, "fetched_at": 0.0, "last_forced": 0.0}
_PUBKEY_TTL_SECONDS = 24 * 3600
_PUBKEY_FORCE_COOLDOWN_SECONDS = 60


def _parse_expiry(value, now: float) -> float:
    """AzamPay returns the token expiry as an ISO timestamp or a number. When
    it cannot be read, or looks already past, fall back to a short cache so a
    wrong guess costs one extra token request, never a failed payment."""
    expiry = None
    try:
        if isinstance(value, (int, float)):
            v = float(value)
            expiry = v / 1000 if v > 1e12 else v if v > 1e9 else now + v
        elif isinstance(value, str) and value.strip():
            text = value.strip()
            try:
                expiry = float(text)
                expiry = expiry / 1000 if expiry > 1e12 else expiry if expiry > 1e9 else now + expiry
            except ValueError:
                dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                expiry = dt.timestamp()
    except (ValueError, OverflowError):
        expiry = None
    if expiry is None or expiry < now + 30:
        return now + 300
    return min(expiry, now + 3600)


def _extract_pem(parsed) -> str | None:
    candidate = None
    if isinstance(parsed, str):
        candidate = parsed
    elif isinstance(parsed, dict):
        data = parsed.get("data")
        candidate = (data if isinstance(data, str) else None) or parsed.get("publicKey") or parsed.get("raw") \
            or (_as_dict(data).get("publicKey") if isinstance(data, dict) else None)
    if not candidate or not isinstance(candidate, str):
        return None
    candidate = candidate.strip()
    if "BEGIN" not in candidate:
        candidate = "-----BEGIN PUBLIC KEY-----\n" + candidate + "\n-----END PUBLIC KEY-----"
    return candidate


def _verify_rsa_signature(pem: str, message: str, signature_b64: str) -> bool:
    from cryptography import x509
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    try:
        signature = base64.b64decode(signature_b64, validate=False)
    except (ValueError, TypeError):
        return False
    pem_bytes = pem.encode("utf-8")
    try:
        public_key = serialization.load_pem_public_key(pem_bytes)
    except ValueError:
        try:
            public_key = x509.load_pem_x509_certificate(pem_bytes).public_key()
        except ValueError:
            logger.error("AzamPay public key could not be parsed")
            return False
    try:
        public_key.verify(signature, message.encode("utf-8"), padding.PKCS1v15(), hashes.SHA256())
        return True
    except (InvalidSignature, TypeError, ValueError):
        return False


class AzamPayGateway:
    name = "azampay"
    live = True
    async_flow = True

    # -- auth ---------------------------------------------------------------

    def _token(self, force: bool = False) -> str:
        now = time.time()
        with _token_lock:
            if not force and _token_cache["token"] and _token_cache["expires_at"] - 60 > now:
                return _token_cache["token"]
            status, data = _http_json(
                "POST", f"{settings.azampay_auth_url}/AppRegistration/GenerateToken",
                body={
                    "appName": settings.azampay_app_name,
                    "clientId": settings.azampay_client_id,
                    "clientSecret": settings.azampay_client_secret,
                },
            )
            body = _as_dict(data)
            token = _as_dict(body.get("data")).get("accessToken")
            if status >= 400 or body.get("success") is False or not token:
                # Never log the secret. The status and provider message are enough.
                logger.error("AzamPay token request failed: status=%s message=%s", status, body.get("message"))
                raise PaymentGatewayError(
                    "The payment provider is temporarily unavailable. Please try again shortly.",
                    f"token request failed status={status}", definitive=status < 500,
                )
            _token_cache["token"] = token
            _token_cache["expires_at"] = _parse_expiry(_as_dict(body.get("data")).get("expire"), now)
            return token

    def _headers(self, force_token: bool = False) -> dict:
        headers = {"Authorization": f"Bearer {self._token(force=force_token)}"}
        if settings.azampay_api_key:
            headers["X-API-Key"] = settings.azampay_api_key
        return headers

    # -- collection -----------------------------------------------------------

    def initiate_mno(self, *, amount: int, external_id: str, msisdn: str, provider: str,
                     additional: dict | None = None) -> InitiateResult:
        """Send a mobile-money payment prompt to ``msisdn``. Does not wait for
        the customer: the result arrives later on the callback endpoint."""
        body = {
            "accountNumber": msisdn,
            "amount": amount,
            "currency": settings.currency,
            "externalId": external_id,
            "provider": provider,
        }
        if additional:
            body["additionalProperties"] = additional
        url = f"{settings.azampay_checkout_url}/azampay/mno/checkout"
        status, data = 0, {}
        for attempt in (1, 2):
            status, data = _http_json("POST", url, headers=self._headers(force_token=attempt == 2), body=body)
            if status in (401, 403) and attempt == 1:
                continue  # token may have been revoked or expired early, so refresh once
            break
        parsed = _as_dict(data)
        if status >= 500:
            logger.error("AzamPay checkout 5xx: status=%s externalId=%s", status, external_id)
            raise PaymentGatewayError(
                "The payment provider had a problem. If a payment prompt appears on your phone you can still approve it.",
                f"checkout status={status}", definitive=False,
            )
        if status >= 400 or not parsed.get("success"):
            logger.warning("AzamPay checkout refused: status=%s externalId=%s message=%s",
                           status, external_id, parsed.get("message"))
            raise PaymentGatewayError(
                "The payment could not be started. Check that the phone number matches the mobile-money network you chose, then try again.",
                f"checkout refused status={status}", definitive=True,
            )
        return InitiateResult(parsed.get("transactionId"), str(parsed.get("message") or ""), parsed)

    # -- callback verification ----------------------------------------------

    def _public_key(self, force: bool = False) -> str | None:
        now = time.time()
        with _pubkey_lock:
            if not force and _pubkey_cache["key"] and now - _pubkey_cache["fetched_at"] < _PUBKEY_TTL_SECONDS:
                return _pubkey_cache["key"]
            if force:
                # Callbacks are public, so anyone can post junk that fails verification.
                # Refetch the key at most once a minute so that can't be used to make
                # us hammer AzamPay.
                if now - _pubkey_cache.get("last_forced", 0.0) < _PUBKEY_FORCE_COOLDOWN_SECONDS:
                    return _pubkey_cache["key"]
                _pubkey_cache["last_forced"] = now
            status, data = _http_json(
                "GET", f"{settings.azampay_checkout_url}/azampay/v1/public-key?format=Pem",
                headers=self._headers(),
            )
            pem = _extract_pem(data) if status < 400 else None
            if not pem:
                logger.error("AzamPay public key fetch failed: status=%s", status)
                return None
            _pubkey_cache["key"], _pubkey_cache["fetched_at"] = pem, now
            return pem

    def verify_callback(self, payload: dict) -> tuple[bool, str]:
        """Return (authentic, how). A callback is authentic when its RSA
        signature verifies against AzamPay's public key, or when a callback
        password is configured and matches. Anything else is rejected."""
        expected_password = settings.azampay_callback_password
        supplied_password = str(payload.get("password") or "")
        if expected_password and supplied_password and hmac.compare_digest(
                supplied_password.encode("utf-8"), expected_password.encode("utf-8")):
            return True, "password"

        signature = str(payload.get("signature") or "").strip()
        if not signature:
            return False, "no signature"
        utilityref = str(payload.get("utilityref") or "")
        externalreference = str(payload.get("externalreference") or "")
        messages = [f"{utilityref}{externalreference}{payload.get('transactionstatus') or ''}{payload.get('operator') or ''}"]
        if settings.azampay_allow_short_signature:
            messages.append(f"{utilityref}{externalreference}")

        for force in (False, True):  # second pass refetches the key once, as the docs advise
            try:
                pem = self._public_key(force=force)
            except PaymentGatewayError:
                pem = None
            if not pem:
                continue
            for message in messages:
                if _verify_rsa_signature(pem, message, signature):
                    return True, "signature"
        return False, "signature mismatch"


# ---------------------------------------------------------------------------
# Pesapal (API 3.0, hosted checkout)
# ---------------------------------------------------------------------------

_pesapal_lock = threading.Lock()
_pesapal_cache: dict = {"token": None, "expires_at": 0.0, "ipn_id": None}

# Pesapal's status_code values from GetTransactionStatus.
PESAPAL_STATUS = {0: "pending", 1: "paid", 2: "failed", 3: "reversed"}
_PESAPAL_REF_RE = re.compile(r"^[A-Za-z0-9\-_.:]{1,50}$")


def pesapal_ipn_url() -> str:
    return f"{settings.public_base_url}/api/payments/pesapal/ipn"


class PesapalGateway:
    name = "pesapal"
    async_flow = True
    hosted = True

    @property
    def live(self) -> bool:
        return settings.pesapal_env == "production"

    def _call(self, method: str, path: str, body: dict | None = None, auth: bool = True,
              error_is_status: bool = False) -> dict:
        headers = {"Authorization": f"Bearer {self._token()}"} if auth else {}
        status, data = _http_json(method, f"{settings.pesapal_base_url}{path}", headers=headers, body=body)
        parsed = _as_dict(data)
        error = parsed.get("error")
        has_error = any(error.values()) if isinstance(error, dict) else bool(error)
        if status >= 500:
            raise PaymentGatewayError("The payment provider had a problem. Please try again shortly.",
                                      f"pesapal {path} status={status}", definitive=False)
        # GetTransactionStatus reports an unpaid order through its "error"
        # field ("Pending Payment"); for that call the status code decides.
        if status >= 400 or (has_error and not error_is_status):
            message = (error or {}).get("message") if isinstance(error, dict) else str(error)
            logger.warning("Pesapal %s refused: status=%s error=%s", path, status, message)
            raise PaymentGatewayError("The payment could not be started. Please try again or choose cash on delivery.",
                                      f"pesapal {path} refused status={status}: {message}", definitive=True)
        return parsed

    def _token(self) -> str:
        now = time.time()
        with _pesapal_lock:
            if _pesapal_cache["token"] and _pesapal_cache["expires_at"] - 30 > now:
                return _pesapal_cache["token"]
            data = self._call("POST", "/api/Auth/RequestToken", {
                "consumer_key": settings.pesapal_consumer_key,
                "consumer_secret": settings.pesapal_consumer_secret,
            }, auth=False)
            token = data.get("token")
            if not token:
                logger.error("Pesapal token request returned no token: %s", data.get("message"))
                raise PaymentGatewayError("The payment provider is temporarily unavailable. Please try again shortly.",
                                          "pesapal token missing", definitive=True)
            _pesapal_cache["token"] = token
            # Pesapal tokens live about 5 minutes; expiryDate says exactly when.
            _pesapal_cache["expires_at"] = _parse_expiry(data.get("expiryDate"), now)
            return token

    def ipn_id(self) -> str:
        if settings.pesapal_ipn_id:
            return settings.pesapal_ipn_id
        if _pesapal_cache["ipn_id"]:
            return _pesapal_cache["ipn_id"]
        data = self._call("POST", "/api/URLSetup/RegisterIPN",
                          {"url": pesapal_ipn_url(), "ipn_notification_type": "GET"})
        ipn_id = data.get("ipn_id")
        if not ipn_id:
            raise PaymentGatewayError("The payment provider is temporarily unavailable. Please try again shortly.",
                                      "pesapal RegisterIPN returned no ipn_id", definitive=True)
        logger.info("Registered Pesapal IPN %s -> %s", ipn_id, pesapal_ipn_url())
        _pesapal_cache["ipn_id"] = ipn_id
        return ipn_id

    def start_checkout(self, *, amount: float, reference: str, description: str, customer: dict,
                       callback_url: str, cancellation_url: str | None = None) -> HostedCheckoutResult:
        if not _PESAPAL_REF_RE.match(reference):
            raise PaymentGatewayError("The payment could not be started.", f"bad merchant reference {reference!r}")
        billing = {
            "email_address": customer.get("email") or "",
            "phone_number": customer.get("phone") or "",
            "country_code": "TZ",
            "first_name": (customer.get("first_name") or "")[:50],
            "last_name": (customer.get("last_name") or "")[:50],
        }
        body = {
            "id": reference,
            "currency": settings.currency,
            "amount": float(amount),
            "description": description[:100],
            "callback_url": callback_url,
            "notification_id": self.ipn_id(),
            "billing_address": billing,
        }
        if cancellation_url:
            body["cancellation_url"] = cancellation_url
        data = self._call("POST", "/api/Transactions/SubmitOrderRequest", body)
        tracking_id, redirect_url = data.get("order_tracking_id"), data.get("redirect_url")
        if not tracking_id or not redirect_url:
            raise PaymentGatewayError("The payment could not be started. Please try again.",
                                      "pesapal SubmitOrderRequest missing tracking id or redirect url", definitive=True)
        return HostedCheckoutResult(tracking_id, redirect_url, data)

    def get_status(self, tracking_id: str) -> dict:
        data = self._call("GET", "/api/Transactions/GetTransactionStatus?orderTrackingId="
                          + urllib.parse.quote(tracking_id, safe=""), error_is_status=True)
        try:
            code = int(data.get("status_code"))
        except (TypeError, ValueError):
            code = 0
        return {
            "status": PESAPAL_STATUS.get(code, "pending"),
            "amount": data.get("amount"),
            "currency": data.get("currency"),
            "confirmation_code": str(data.get("confirmation_code") or "") or None,
            "payment_method": str(data.get("payment_method") or "")[:40],
            "payment_account": str(data.get("payment_account") or "")[:40],
            "description": str(data.get("payment_status_description") or "")[:80],
            "merchant_reference": data.get("merchant_reference"),
        }


def pesapal_missing_settings() -> list[str]:
    missing = []
    if settings.pesapal_env not in ("sandbox", "production"):
        missing.append("PESAPAL_ENV (must be sandbox or production)")
    if not settings.pesapal_consumer_key:
        missing.append("PESAPAL_CONSUMER_KEY")
    if not settings.pesapal_consumer_secret:
        missing.append("PESAPAL_CONSUMER_SECRET")
    if not settings.public_base_url.startswith("http"):
        missing.append("PUBLIC_BASE_URL (Pesapal must reach this server)")
    return missing


# ---------------------------------------------------------------------------
# Selection and public configuration
# ---------------------------------------------------------------------------

def azampay_missing_settings() -> list[str]:
    missing = []
    if settings.azampay_env not in ("sandbox", "production"):
        missing.append("AZAMPAY_ENV (must be sandbox or production)")
    if not settings.azampay_app_name:
        missing.append("AZAMPAY_APP_NAME")
    if not settings.azampay_client_id:
        missing.append("AZAMPAY_CLIENT_ID")
    if not settings.azampay_client_secret:
        missing.append("AZAMPAY_CLIENT_SECRET")
    return missing


def get_gateway() -> InstantPaymentGateway | MobileMoneyGateway | HostedCheckoutGateway:
    """The configured payment gateway. Raises PaymentNotConfiguredError when a
    real provider is selected without its credentials (never falls back to
    the sandbox)."""
    provider = settings.payment_provider
    if provider in SANDBOX_PROVIDERS:
        return SandboxGateway()
    if provider == "azampay":
        missing = azampay_missing_settings()
        if missing:
            logger.error("AzamPay is selected but not configured. Missing: %s", ", ".join(missing))
            raise PaymentNotConfiguredError(
                "Online payment is temporarily unavailable. Please choose cash on delivery or try again later."
            )
        return AzamPayGateway()
    if provider == "pesapal":
        missing = pesapal_missing_settings()
        if missing:
            logger.error("Pesapal is selected but not configured. Missing: %s", ", ".join(missing))
            raise PaymentNotConfiguredError(
                "Online payment is temporarily unavailable. Please choose cash on delivery or try again later."
            )
        return PesapalGateway()
    logger.error("Unknown PAYMENT_PROVIDER %r", provider)
    raise PaymentNotConfiguredError(
        "Online payment is temporarily unavailable. Please choose cash on delivery or try again later."
    )


def is_test_mode() -> bool:
    """True whenever no real money can move (local sandbox or AzamPay's test environment)."""
    if settings.payment_provider in SANDBOX_PROVIDERS:
        return True
    if settings.payment_provider == "pesapal":
        return settings.pesapal_env != "production"
    return settings.payment_provider == "azampay" and settings.azampay_env != "production"


def public_payment_config() -> dict:
    """What the browser needs to render the payment step. Contains no secrets."""
    if settings.payment_provider == "azampay":
        methods = ["mobile_money"] + (["cash_delivery"] if settings.cash_on_delivery_enabled else [])
        return {
            "paymentProvider": "azampay",
            "sandboxMode": is_test_mode(),
            "paymentMethods": methods,
            "mobileProviders": list(MNO_PROVIDERS),
            "maxOnlineAmount": AZAMPAY_MAX_AMOUNT,
            "paymentIntentTtlMinutes": settings.payment_intent_ttl_minutes,
        }
    if settings.payment_provider == "pesapal":
        methods = ["pesapal"] + (["cash_delivery"] if settings.cash_on_delivery_enabled else [])
        return {
            "paymentProvider": "pesapal",
            "sandboxMode": is_test_mode(),
            "paymentMethods": methods,
            "mobileProviders": [],
            "maxOnlineAmount": None,
            "paymentIntentTtlMinutes": settings.pesapal_intent_ttl_minutes,
        }
    return {
        "paymentProvider": settings.payment_provider,
        "sandboxMode": True,
        "paymentMethods": ["card", "wallet", "cash_delivery"],
        "mobileProviders": [],
        "maxOnlineAmount": None,
        "paymentIntentTtlMinutes": settings.payment_intent_ttl_minutes,
    }


def serialize_payment(payment: dict) -> dict:
    out = dict(payment)
    out["metadata"] = json.loads(out["metadata"]) if out.get("metadata") else {}
    return out
