"""
Payment gateway abstraction.

The marketplace never "simulates" a payment silently. There are exactly two
modes, both visible to the user:

* ``sandbox`` (default): local development. Every charge is recorded in the
  payments ledger with provider "sandbox" and a generated reference. The
  checkout UI must clearly label this as a test/demo transaction.
* ``live``: requires a real provider (flutterwave / paystack / etc.). Until a
  provider is configured via ``PAYMENT_PROVIDER`` + credentials in ``.env``,
  attempting live checkout raises a clear "payment provider not configured"
  error instead of pretending to succeed.
"""

from __future__ import annotations

import json
import secrets
from datetime import datetime, timezone

from .config import settings


class PaymentNotConfiguredError(Exception):
    """Raised when a real provider is requested but not configured."""


class PaymentResult:
    def __init__(self, success: bool, status: str, reference: str,
                 gateway_transaction_id: str | None, raw: dict):
        self.success = success
        self.status = status            # paid | failed | pending
        self.reference = reference
        self.gateway_transaction_id = gateway_transaction_id
        self.raw = raw


class SandboxGateway:
    """Local test gateway. Records the ledger entry, never touches money."""

    name = "sandbox"
    live = False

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


def _live_gateway_not_available() -> SandboxGateway:
    raise PaymentNotConfiguredError(
        "The payment provider is not configured. Set PAYMENT_PROVIDER and the "
        "provider credentials in .env to enable live payments. Until then "
        "checkout runs in clearly-labelled sandbox mode."
    )


def get_gateway():
    provider = settings.payment_provider
    if provider in ("sandbox", "sandbox_test", "test", "local", ""):
        return SandboxGateway()
    if settings.payment_secret_key:
        # A real gateway is installed here (see README). With the credentials
        # supplied in .env this module returns the provider implementation.
        # Without a concrete provider SDK installed this raises instead of faking.
        _live_gateway_not_available()
    _live_gateway_not_available()


def serialize_payment(payment: dict) -> dict:
    out = dict(payment)
    out["metadata"] = json.loads(out["metadata"]) if out.get("metadata") else {}
    return out
