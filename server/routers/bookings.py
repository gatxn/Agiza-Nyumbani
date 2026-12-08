"""Bookings: customer creates/cancels; vendor confirms/declines (in vendor router).

Booking state machine is server-enforced: a customer booking starts `pending`;
only the vendor can move it to `confirmed` or `declined`; the customer can
cancel their own pending/confirmed booking. No auto-confirmation anywhere.
"""

import json
import logging

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..db import PgConnection, new_id, now_ms, row_to_dict, utcnow_iso
from ..payment_flow import (
    cancel_pending_booking_payments,
    expire_stale_intents,
    flag_cancelled_paid_booking,
    send_payment_prompt,
    start_hosted_checkout,
)
from ..payments import (
    AZAMPAY_MAX_AMOUNT,
    MNO_PROVIDERS,
    PaymentGatewayError,
    PaymentNotConfiguredError,
    get_gateway,
    mask_msisdn,
    normalize_msisdn,
    whole_tzs,
)
from ..schemas import BookingIn, BookingPayIn
from ..security import get_current_user, get_db, rate_limited

logger = logging.getLogger("agiza_nyumbani.payments")

router = APIRouter(prefix="/api/bookings", tags=["bookings"])


def _service_dict(conn: PgConnection, product_id: str) -> dict | None:
    row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
    if row is None or row["type"] != "service":
        return None
    return dict(row)


@router.get("")
def my_bookings(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    rows = conn.execute(
        "SELECT * FROM bookings WHERE customer_id = ? ORDER BY created_at DESC", (user["id"],)
    ).fetchall()
    return {"bookings": [dict(r) for r in rows]}


@router.post("", status_code=201)
def create_booking(body: BookingIn, user: dict = Depends(get_current_user),
                   conn: PgConnection = Depends(get_db)):
    service = _service_dict(conn, body.product_id)
    if service is None:
        raise HTTPException(status_code=404, detail="Service not found.")
    vendor = conn.execute("SELECT vendor_status, is_active FROM users WHERE id = ?",
                          (service["vendor_id"],)).fetchone()
    if not vendor or vendor["vendor_status"] != "APPROVED" or not vendor["is_active"]:
        raise HTTPException(status_code=403, detail="This service's vendor is not approved.")

    # Slot validation: booking_date + time_slot must be offered by the vendor.
    slots = []
    try:
        import json
        slots = json.loads(service["availability_slots"] or "[]")
    except (ValueError, TypeError):
        slots = []
    if slots and body.time_slot not in slots:
        raise HTTPException(status_code=422, detail="Selected time slot is not available.")

    customer_name = (user.get("first_name") or "") + " " + (user.get("last_name") or "")
    now = utcnow_iso()
    booking_id = new_id("bk")
    booking_number = "BK-" + str(70000 + int(booking_id.split("-")[1], 16) % 100000)
    status = "pending"  # never auto-confirm
    conn.execute(
        """INSERT INTO bookings (id, booking_number, customer_id, customer_name,
           customer_phone, vendor_id, vendor_name, product_id, service_name,
           booking_date, time_slot, duration_minutes, amount, status, special_requirements,
           payment_status, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (booking_id, booking_number, user["id"], customer_name.strip(),
         body.customer_phone, service["vendor_id"], service["vendor_name"],
         service["id"], service["name"], body.booking_date, body.time_slot,
         service["duration_minutes"], service["price"], status,
         body.special_requirements, "due" if body.payment_option == "pay_now" else "none",
         now, now),
    )
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), service["vendor_id"], "New Booking Request",
         f"{customer_name.strip()} requested {service['name']} on {body.booking_date} at {body.time_slot}.", 0, now),
    )
    conn.commit()
    booking = row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone())
    return {"booking": booking}


@router.post("/{booking_id}/cancel")
def cancel_booking(booking_id: str, user: dict = Depends(get_current_user),
                   conn: PgConnection = Depends(get_db)):
    booking = row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone())
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    if booking["customer_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="You can only cancel your own bookings.")
    if booking["status"] in ("cancelled", "declined"):
        raise HTTPException(status_code=409, detail="This booking cannot be cancelled.")
    now = utcnow_iso()
    cancel_pending_booking_payments(conn, booking_id)
    flag_cancelled_paid_booking(conn, booking, now)
    conn.execute("UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?", (now, booking_id))
    conn.commit()
    return {"ok": True}


@router.post("/{booking_id}/pay",
             dependencies=[Depends(rate_limited("booking_pay", 10))])
def pay_booking(booking_id: str, body: BookingPayIn, user: dict = Depends(get_current_user),
                conn: PgConnection = Depends(get_db)):
    """Pay for a booking once the vendor has confirmed it. With AzamPay this sends
    a mobile-money prompt and the booking is marked paid only by the verified
    callback. Nothing here trusts the browser."""
    expire_stale_intents(conn)
    booking = row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ? FOR UPDATE", (booking_id,)).fetchone())
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    if booking["customer_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="You can only pay for your own bookings.")
    if booking["status"] != "confirmed":
        raise HTTPException(status_code=409, detail="You can pay once the vendor has confirmed your booking.")
    if booking["payment_status"] == "paid":
        raise HTTPException(status_code=409, detail="This booking is already paid.")

    now = utcnow_iso()
    amount_tzs = whole_tzs(booking["amount"])
    if amount_tzs < 1:
        raise HTTPException(status_code=422, detail="This booking has nothing to pay.")

    if settings.payment_provider == "pesapal":
        # Hosted checkout: one Pesapal order per attempt. An earlier unpaid
        # attempt is closed first so only the newest one can be paid.
        try:
            gateway = get_gateway()
        except PaymentNotConfiguredError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        cancel_pending_booking_payments(conn, booking_id)
        intent_id = new_id("pi")
        conn.execute(
            """INSERT INTO payment_intents (id, user_id, provider, channel, msisdn_masked, amount, currency, status,
               booking_id, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (intent_id, user["id"], gateway.name, gateway.name, None, amount_tzs, settings.currency, "pending",
             booking_id, now_ms() + settings.pesapal_intent_ttl_minutes * 60_000, now, now))
        conn.execute(
            """INSERT INTO payments (id, booking_id, user_id, amount, currency, provider, status, reference, metadata,
               created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (new_id("pay"), booking_id, user["id"], booking["amount"], settings.currency, gateway.name, "pending",
             intent_id, json.dumps({"intent_id": intent_id}), now, now))
        conn.commit()
        try:
            redirect_url = start_hosted_checkout(
                conn, gateway, intent_id, amount_tzs,
                customer={"email": user.get("email"), "phone": booking.get("customer_phone") or user.get("phone"),
                          "first_name": user.get("first_name"), "last_name": user.get("last_name")},
                description=f"Booking {booking['booking_number']}: {booking['service_name']}",
                return_url=f"{settings.public_base_url}/?payment_intent={intent_id}")
        except PaymentGatewayError as exc:
            raise HTTPException(status_code=502, detail=exc.user_message) from exc
        return {"payment": {"status": "pending", "provider": "pesapal", "intentId": intent_id,
                            "redirectUrl": redirect_url, "amount": amount_tzs,
                            "expiresInSeconds": settings.pesapal_intent_ttl_minutes * 60}}

    if settings.payment_provider != "azampay":
        # Local development only: the sandbox gateway "charges" instantly.
        try:
            gateway = get_gateway()
        except PaymentNotConfiguredError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        result = gateway.charge(booking["amount"], settings.currency, user, booking["booking_number"])
        conn.execute(
            """INSERT INTO payments (id, booking_id, user_id, amount, currency, provider, status, reference,
               gateway_transaction_id, metadata, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (new_id("pay"), booking_id, user["id"], booking["amount"], settings.currency, gateway.name,
             result.status, result.reference, result.gateway_transaction_id, json.dumps(result.raw), now, now))
        conn.execute("UPDATE bookings SET payment_status = 'paid', updated_at = ? WHERE id = ?", (now, booking_id))
        conn.commit()
        return {"payment": {"status": "paid", "provider": gateway.name}, "sandboxMode": True}

    if body.mobile_provider not in MNO_PROVIDERS:
        raise HTTPException(status_code=422, detail="Please choose your mobile-money network.")
    msisdn = normalize_msisdn(body.mobile_number)
    if msisdn is None:
        raise HTTPException(status_code=422, detail="Enter a valid Tanzanian mobile number, for example 0712 345 678.")
    if amount_tzs > AZAMPAY_MAX_AMOUNT:
        raise HTTPException(status_code=422, detail=f"Mobile-money payments are limited to TZS {AZAMPAY_MAX_AMOUNT:,}.")
    try:
        gateway = get_gateway()
    except PaymentNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    # A prompt may already be waiting on the customer's phone: resume it, never send a second.
    existing = row_to_dict(conn.execute(
        "SELECT * FROM payment_intents WHERE booking_id = ? AND status = 'pending' AND expires_at > ? "
        "ORDER BY created_at DESC LIMIT 1", (booking_id, now_ms())).fetchone())
    if existing:
        return {"payment": {
            "status": "pending", "provider": "azampay", "intentId": existing["id"], "network": existing["channel"],
            "phone": existing["msisdn_masked"], "amount": int(existing["amount"]),
            "expiresInSeconds": max(1, int((existing["expires_at"] - now_ms()) / 1000)), "resumed": True}}

    intent_id = new_id("pi")
    conn.execute(
        """INSERT INTO payment_intents (id, user_id, provider, channel, msisdn_masked, amount, currency, status,
           booking_id, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (intent_id, user["id"], gateway.name, body.mobile_provider, mask_msisdn(msisdn), amount_tzs,
         settings.currency, "pending", booking_id, now_ms() + settings.payment_intent_ttl_minutes * 60_000, now, now))
    conn.execute(
        """INSERT INTO payments (id, booking_id, user_id, amount, currency, provider, status, reference, metadata,
           created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (new_id("pay"), booking_id, user["id"], booking["amount"], settings.currency, gateway.name, "pending",
         intent_id, json.dumps({"intent_id": intent_id, "network": body.mobile_provider}), now, now))
    conn.commit()
    try:
        send_payment_prompt(conn, gateway, intent_id, amount_tzs, msisdn, body.mobile_provider)
    except PaymentGatewayError as exc:
        raise HTTPException(status_code=502, detail=exc.user_message) from exc
    return {"payment": {
        "status": "pending", "provider": "azampay", "intentId": intent_id, "network": body.mobile_provider,
        "phone": mask_msisdn(msisdn), "amount": amount_tzs,
        "expiresInSeconds": settings.payment_intent_ttl_minutes * 60}}