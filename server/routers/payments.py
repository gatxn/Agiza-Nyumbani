"""Online payment endpoints.

* POST /api/payments/azampay/callback — called by AzamPay, not by browsers.
  It is the ONLY thing that can mark an online order paid. Every callback is
  authenticated (RSA signature or shared password) before any state changes,
  matched to a payment we created, checked for the right amount, and applied at
  most once.
* GET  /api/payments/intents/{id}        — the checkout screen polls this.
* POST /api/payments/intents/{id}/cancel — the customer abandons an unpaid checkout.
"""

import logging

from fastapi import APIRouter, Body, Depends, HTTPException

from ..config import settings
from ..db import PgConnection, now_ms, row_to_dict
from ..payment_flow import complete_intent, expire_stale_intents, fail_intent, load_order_bundle
from ..payments import (
    PaymentNotConfiguredError,
    classify_status,
    get_gateway,
    mask_msisdn,
    normalize_msisdn,
)
from ..security import get_current_user, get_db, rate_limited

logger = logging.getLogger("agiza_nyumbani.payments")

router = APIRouter(prefix="/api/payments", tags=["payments"])

# Callback fields that may identify our payment. AzamPay's docs do not say
# which one echoes the externalId we sent, so any that matches a known intent
# id is accepted (our ids all start with "pi-").
_REFERENCE_FIELDS = ("utilityref", "externalreference", "reference", "externalId", "externalid")


def _find_intent_id(conn: PgConnection, payload: dict) -> str | None:
    for field in _REFERENCE_FIELDS:
        candidate = str(payload.get(field) or "").strip()
        if candidate.startswith("pi-") and conn.execute(
                "SELECT 1 FROM payment_intents WHERE id = ?", (candidate,)).fetchone():
            return candidate
    return None


def _to_float(value) -> float | None:
    try:
        return float(str(value).replace(",", ""))
    except (TypeError, ValueError):
        return None


@router.post("/azampay/callback", dependencies=[Depends(rate_limited("azampay_callback", 300))])
def azampay_callback(payload: dict = Body(...), conn: PgConnection = Depends(get_db)):
    if settings.payment_provider != "azampay":
        raise HTTPException(status_code=404, detail="Not found.")
    try:
        gateway = get_gateway()
    except PaymentNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail="Payments are not configured.") from exc

    authentic, how = gateway.verify_callback(payload)
    if not authentic:
        logger.warning("Rejected AzamPay callback (%s) for reference=%r externalreference=%r",
                       how, payload.get("utilityref"), payload.get("externalreference"))
        raise HTTPException(status_code=401, detail="Callback could not be verified.")

    intent_id = _find_intent_id(conn, payload)
    if intent_id is None:
        # Verified but not ours (a test ping, or another system on the same
        # account). Acknowledge so AzamPay stops retrying, change nothing.
        logger.info("AzamPay callback with no matching payment: utilityref=%r", payload.get("utilityref"))
        return {"ok": True, "result": "ignored"}

    status = classify_status(payload.get("transactionstatus"))
    gateway_reference = (str(payload.get("mnoreference") or payload.get("transid")
                             or payload.get("reference") or "").strip()) or None
    msisdn = normalize_msisdn(str(payload.get("msisdn") or ""))
    summary = {
        "status": str(payload.get("transactionstatus") or "")[:40],
        "operator": str(payload.get("operator") or "")[:40],
        "reference": gateway_reference,
        "transid": str(payload.get("transid") or "")[:80],
        "amount": payload.get("amount"),
        "phone": mask_msisdn(msisdn) if msisdn else None,
        "verified_via": how,
    }  # deliberately excludes the gateway's user/password/signature fields

    if status == "success":
        result = complete_intent(conn, intent_id, gateway_reference, summary, _to_float(payload.get("amount")))
    elif status == "failed":
        result = "failed" if fail_intent(conn, intent_id, "declined") else "no_change"
    else:
        logger.warning("AzamPay callback with unrecognised status %r for %s", payload.get("transactionstatus"), intent_id)
        result = "no_change"
    conn.commit()
    logger.info("AzamPay callback for %s: %s (%s)", intent_id, result, how)
    return {"ok": True, "result": result}


def _own_intent(conn: PgConnection, intent_id: str, user: dict) -> dict:
    intent = row_to_dict(conn.execute(
        "SELECT * FROM payment_intents WHERE id = ? AND user_id = ?", (intent_id, user["id"])).fetchone())
    if intent is None:
        raise HTTPException(status_code=404, detail="Payment not found.")
    return intent


def _intent_payload(conn: PgConnection, intent: dict) -> dict:
    out = {
        "intent": {
            "id": intent["id"],
            "status": intent["status"],
            "amount": intent["amount"],
            "currency": intent["currency"],
            "network": intent["channel"],
            "phone": intent["msisdn_masked"],
            "failureReason": (intent["failure_reason"] or "").split(":")[0] or None,
            "expiresAt": intent["expires_at"],
            "secondsLeft": max(0, int((intent["expires_at"] - now_ms()) / 1000)) if intent["status"] == "pending" else 0,
        },
    }
    if intent.get("booking_id"):
        out["intent"]["bookingId"] = intent["booking_id"]
    if intent["status"] == "paid":
        if intent.get("booking_id"):
            out["booking"] = row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ?", (intent["booking_id"],)).fetchone())
        else:
            rows = conn.execute("SELECT id FROM orders WHERE payment_intent_id = ? ORDER BY created_at", (intent["id"],)).fetchall()
            out["orders"] = [load_order_bundle(conn, r["id"]) for r in rows]
    return out


@router.get("/intents/{intent_id}")
def intent_status(intent_id: str, user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    intent = _own_intent(conn, intent_id, user)
    if intent["status"] == "pending" and intent["expires_at"] < now_ms():
        fail_intent(conn, intent_id, "expired")
        conn.commit()
        intent = _own_intent(conn, intent_id, user)
    expire_stale_intents(conn)
    return _intent_payload(conn, intent)


@router.post("/intents/{intent_id}/cancel")
def cancel_intent(intent_id: str, user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    intent = _own_intent(conn, intent_id, user)
    if intent["status"] == "paid":
        raise HTTPException(status_code=409, detail="This payment has already been completed.")
    if intent["status"] == "pending":
        fail_intent(conn, intent_id, "cancelled")
        conn.commit()
        intent = _own_intent(conn, intent_id, user)
    return _intent_payload(conn, intent)
