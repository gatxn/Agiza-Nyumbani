"""
Order and payment state transitions for online (mobile-money) checkout.

An online checkout creates its orders up front (reserving stock) in a pending
state, then waits for the gateway's verified callback. These helpers are the
only place an order moves from "awaiting payment" to paid, or back out of it:

* complete_intent: payment confirmed -> orders paid, vendor + delivery created
* fail_intent:     declined / cancelled / expired -> orders cancelled, stock
                   restored, the customer's cart put back
* expire_stale_intents: lazily expires intents nobody completed in time

None of them commit. The caller owns the transaction. Each takes a row lock on
the payment intent first, so a callback and a status poll racing each other
cannot both act on the same payment.
"""

from __future__ import annotations

import json
import logging

from .db import PgConnection, find_nearest_available_driver, new_id, now_ms, row_to_dict, utcnow_iso
from .payments import PaymentGatewayError

logger = logging.getLogger("agiza_nyumbani.payments")

REASON_TEXT = {
    "expired": "The payment was not completed in time.",
    "cancelled": "The payment was cancelled.",
    "declined": "The payment was declined or not approved on the phone.",
    "amount_mismatch": "The amount received did not match the order total.",
    "gateway_rejected": "The payment provider could not start the payment.",
}


def _notify(conn: PgConnection, user_id: str, title: str, message: str, now: str) -> None:
    conn.execute(
        "INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?,?,?,?,?,?)",
        (new_id("notif"), user_id, title, message, 0, now),
    )


def _notify_admins(conn: PgConnection, title: str, message: str, now: str) -> None:
    for admin in conn.execute("SELECT id FROM users WHERE role = 'ADMIN' AND is_active = 1").fetchall():
        _notify(conn, admin["id"], title, message, now)


notify_admins = _notify_admins


def flag_cancelled_paid_booking(conn: PgConnection, booking: dict, now: str) -> None:
    """A booking that was already paid has been cancelled. Money must go back to
    the customer, and refunds are done by hand in the provider dashboard."""
    if booking.get("payment_status") == "paid":
        _notify_admins(
            conn, "Refund needed for cancelled booking",
            f"Booking {booking['booking_number']} ({booking['service_name']}) was paid and has been cancelled. "
            "Refund the customer from the payment provider dashboard.", now)


def cancel_pending_booking_payments(conn: PgConnection, booking_id: str) -> None:
    for row in conn.execute("SELECT id FROM payment_intents WHERE booking_id = ? AND status = 'pending'",
                            (booking_id,)).fetchall():
        fail_intent(conn, row["id"], "cancelled")


def _lock_intent(conn: PgConnection, intent_id: str) -> dict | None:
    return row_to_dict(conn.execute(
        "SELECT * FROM payment_intents WHERE id = ? FOR UPDATE", (intent_id,)).fetchone())


def finalize_new_order(conn: PgConnection, order_id: str, now: str) -> None:
    """Once an order is confirmed (paid online, or accepted as cash on
    delivery): tell the vendor and create the delivery, auto-assigning the
    nearest online driver if there is one. Safe to call twice."""
    if conn.execute("SELECT 1 FROM deliveries WHERE order_id = ?", (order_id,)).fetchone():
        return
    order = row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone())
    if order is None or order["order_status"] == "cancelled":
        return

    _notify(conn, order["vendor_id"], "New Order Received",
            f"{(order.get('customer_name') or '').strip()} placed order {order['order_number']} "
            f"for TZS {order['total_amount']:,.0f}.", now)

    vendor_loc = conn.execute(
        "SELECT pickup_lat, pickup_lng FROM vendor_profiles WHERE user_id = ?", (order["vendor_id"],)).fetchone()
    pickup_lat = vendor_loc["pickup_lat"] if vendor_loc else None
    pickup_lng = vendor_loc["pickup_lng"] if vendor_loc else None
    driver_id = find_nearest_available_driver(conn, pickup_lat, pickup_lng)
    conn.execute(
        """INSERT INTO deliveries (id, order_id, driver_id, status, pickup_lat, pickup_lng,
           dropoff_lat, dropoff_lng, delivery_fee, assigned_at, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (new_id("dlv"), order_id, driver_id, "assigned" if driver_id else "pending_assignment",
         pickup_lat, pickup_lng, order.get("dropoff_lat"), order.get("dropoff_lng"),
         order["shipping_fee"], now if driver_id else None, now, now),
    )
    if driver_id:
        _notify(conn, driver_id, "New Delivery Assigned",
                f"You've been assigned to deliver order {order['order_number']}.", now)


def mark_cod_paid_if_due(conn: PgConnection, order_id: str, now: str) -> None:
    """Cash on delivery is collected when the order is handed over, so
    delivery is the moment its payment becomes paid. No-op for any other order."""
    order = row_to_dict(conn.execute(
        "SELECT payment_method, payment_status, order_number FROM orders WHERE id = ?", (order_id,)).fetchone())
    if not order or order["payment_method"] != "cash_delivery" or order["payment_status"] != "pending":
        return
    ref = f"CASH-{order['order_number']}"
    conn.execute("UPDATE orders SET payment_status = 'paid', payment_reference = ?, updated_at = ? WHERE id = ?",
                 (ref, now, order_id))
    conn.execute("UPDATE payments SET status = 'paid', reference = ?, updated_at = ? WHERE order_id = ? AND status = 'pending'",
                 (ref, now, order_id))


def send_payment_prompt(conn: PgConnection, gateway, intent_id: str, amount: int, msisdn: str, network: str) -> None:
    """Ask the gateway to prompt the customer's phone. Call AFTER the orders or
    booking and the intent have been committed, so a crash can never charge
    someone for something that does not exist.

    A definite refusal fails the intent (undoing the reservation) and re-raises.
    An unknown outcome (timeout, provider error) keeps it pending, because the
    customer may still receive the prompt, and returns normally."""
    try:
        result = gateway.initiate_mno(amount=amount, external_id=intent_id, msisdn=msisdn, provider=network)
    except PaymentGatewayError as exc:
        if exc.definitive:
            fail_intent(conn, intent_id, "gateway_rejected")
            conn.commit()
            raise
        logger.warning("Payment prompt outcome unknown for %s: %s", intent_id, exc)
        return
    conn.execute("UPDATE payment_intents SET gateway_transaction_id = ?, updated_at = ? WHERE id = ?",
                 (result.transaction_id, utcnow_iso(), intent_id))
    conn.execute("UPDATE payments SET gateway_transaction_id = ? WHERE reference = ? AND status = 'pending'",
                 (result.transaction_id, intent_id))
    conn.commit()


def start_hosted_checkout(conn: PgConnection, gateway, intent_id: str, amount: int, customer: dict,
                          description: str, return_url: str) -> str:
    """Hosted checkout (Pesapal): register the order with the provider and
    return the page the customer must be sent to. Call AFTER the orders or
    booking and the intent have been committed. A refusal fails the intent
    (undoing the reservation) and re-raises."""
    try:
        result = gateway.start_checkout(amount=amount, reference=intent_id, description=description,
                                        customer=customer, callback_url=return_url)
    except PaymentGatewayError as exc:
        fail_intent(conn, intent_id, "gateway_rejected")
        conn.commit()
        raise
    conn.execute("UPDATE payment_intents SET gateway_transaction_id = ?, updated_at = ? WHERE id = ?",
                 (result.tracking_id, utcnow_iso(), intent_id))
    conn.execute("UPDATE payments SET gateway_transaction_id = ? WHERE reference = ? AND status = 'pending'",
                 (result.tracking_id, intent_id))
    conn.commit()
    return result.redirect_url


def sync_hosted_intent(conn: PgConnection, gateway, intent_id: str) -> str:
    """Ask the provider for the real status of a hosted-checkout payment and
    apply it. Notifications and browser returns only tell us *which* payment
    to check; the status itself always comes from this server-to-server call,
    so a forged notification cannot mark anything paid. Returns the outcome
    (paid / already_paid / late_payment / amount_mismatch / failed / pending /
    reversed / no_change). Does not commit."""
    intent = row_to_dict(conn.execute("SELECT * FROM payment_intents WHERE id = ?", (intent_id,)).fetchone())
    if intent is None or not intent.get("gateway_transaction_id"):
        return "no_change"
    status = gateway.get_status(intent["gateway_transaction_id"])
    if status.get("merchant_reference") and status["merchant_reference"] != intent_id:
        logger.warning("Pesapal status for %s names another reference %r", intent_id, status["merchant_reference"])
        return "no_change"
    summary = {k: status.get(k) for k in ("status", "payment_method", "payment_account", "description",
                                          "confirmation_code", "amount", "currency")}
    if status["status"] == "paid":
        return complete_intent(conn, intent_id, status.get("confirmation_code") or intent["gateway_transaction_id"],
                               summary, status.get("amount"))
    if status["status"] == "failed":
        return "failed" if fail_intent(conn, intent_id, "declined") else "no_change"
    if status["status"] == "reversed":
        if intent["status"] == "paid":
            _notify_admins(conn, "Payment reversed",
                           f"Pesapal reports payment {intent_id} ({float(intent['amount']):,.0f} {intent['currency']}) "
                           "as reversed. Check the related orders before delivering.", utcnow_iso())
            return "reversed"
        return "failed" if fail_intent(conn, intent_id, "declined") else "no_change"
    return "pending"


def _restore_stock_and_cart(conn: PgConnection, order: dict) -> None:
    conn.execute(
        "UPDATE products SET stock_quantity = stock_quantity + "
        "(SELECT oi.quantity FROM order_items oi WHERE oi.order_id = ? AND oi.product_id = products.id) "
        "WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ?)",
        (order["id"], order["id"]),
    )
    for item in conn.execute("SELECT product_id, quantity FROM order_items WHERE order_id = ?",
                             (order["id"],)).fetchall():
        conn.execute(
            """INSERT INTO cart_items (user_id, product_id, quantity)
               SELECT ?, p.id, ? FROM products p WHERE p.id = ? AND p.status = 'active'
               ON CONFLICT (user_id, product_id)
               DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, 99)""",
            (order["customer_id"], item["quantity"], item["product_id"]),
        )


def fail_intent(conn: PgConnection, intent_id: str, reason: str, detail: str = "") -> bool:
    """Payment did not happen. Cancel its orders, give the stock back and put
    the items back in the customer's cart. Returns False if it was no longer
    pending (already paid, or already failed)."""
    intent = _lock_intent(conn, intent_id)
    if intent is None or intent["status"] != "pending":
        return False
    now = utcnow_iso()
    if intent.get("booking_id"):
        conn.execute("UPDATE payments SET status = 'failed', updated_at = ? WHERE reference = ? AND status = 'pending'",
                     (now, intent_id))
        conn.execute(
            "UPDATE payment_intents SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?",
            (reason if not detail else f"{reason}: {detail}"[:300], now, intent_id))
        _notify(conn, intent["user_id"], "Booking payment not completed",
                REASON_TEXT.get(reason, "The payment was not completed.") + " You can try paying again from My Bookings.", now)
        return True
    for order in conn.execute("SELECT * FROM orders WHERE payment_intent_id = ?", (intent_id,)).fetchall():
        order = dict(order)
        if order["order_status"] != "cancelled":
            conn.execute(
                "UPDATE orders SET order_status = 'cancelled', payment_status = 'failed', updated_at = ? WHERE id = ?",
                (now, order["id"]))
            _restore_stock_and_cart(conn, order)
        conn.execute("UPDATE payments SET status = 'failed', updated_at = ? WHERE order_id = ? AND status = 'pending'",
                     (now, order["id"]))
    conn.execute(
        "UPDATE payment_intents SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?",
        (reason if not detail else f"{reason}: {detail}"[:300], now, intent_id))
    _notify(conn, intent["user_id"], "Payment Not Completed",
            REASON_TEXT.get(reason, "The payment was not completed.") + " Your items are back in your cart.", now)
    return True


def complete_intent(conn: PgConnection, intent_id: str, gateway_reference: str | None,
                    payload_summary: dict, received_amount: float | None) -> str:
    """The gateway confirmed payment. Returns one of:
    ``paid`` / ``already_paid`` / ``late_payment`` / ``amount_mismatch`` / ``unknown_intent``.
    Money is only ever treated as received when the intent exists, is still
    pending, and the amount matches what we asked for."""
    intent = _lock_intent(conn, intent_id)
    if intent is None:
        return "unknown_intent"
    now = utcnow_iso()
    summary_json = json.dumps(payload_summary)[:4000]

    if intent["status"] == "paid":
        return "already_paid"

    if received_amount is not None and abs(float(received_amount) - float(intent["amount"])) >= 1:
        conn.execute("UPDATE payment_intents SET callback_payload = ?, updated_at = ? WHERE id = ?",
                     (summary_json, now, intent_id))
        _notify_admins(
            conn, "Payment amount mismatch",
            f"Payment {intent_id} reported {received_amount:,.0f} {intent['currency']} but "
            f"{float(intent['amount']):,.0f} was expected (gateway ref {gateway_reference or 'n/a'}). "
            "Check the provider dashboard and refund or reconcile manually.", now)
        fail_intent(conn, intent_id, "amount_mismatch")
        return "amount_mismatch"

    was_failed = intent["status"] == "failed"
    conn.execute(
        "UPDATE payment_intents SET status = 'paid', failure_reason = NULL, gateway_reference = ?, "
        "callback_payload = ?, updated_at = ? WHERE id = ?",
        (gateway_reference, summary_json, now, intent_id))

    if intent.get("booking_id"):
        return _complete_booking_payment(conn, intent, gateway_reference, was_failed, now)

    orders = [dict(o) for o in conn.execute(
        "SELECT * FROM orders WHERE payment_intent_id = ?", (intent_id,)).fetchall()]
    for order in orders:
        conn.execute("UPDATE orders SET payment_status = 'paid', payment_reference = ?, updated_at = ? WHERE id = ?",
                     (gateway_reference or intent_id, now, order["id"]))
        conn.execute(
            "UPDATE payments SET status = 'paid', reference = ?, gateway_transaction_id = ?, updated_at = ? "
            "WHERE order_id = ?",
            (gateway_reference or intent_id, intent["gateway_transaction_id"], now, order["id"]))

    if was_failed:
        # The customer paid after we had already cancelled the orders (expired
        # or cancelled by them). The money is real, so record it and flag it for a refund.
        order_numbers = ", ".join(o["order_number"] for o in orders) or "n/a"
        _notify_admins(
            conn, "Payment received for cancelled order",
            f"Payment {intent_id} of {float(intent['amount']):,.0f} {intent['currency']} arrived after the "
            f"order(s) {order_numbers} were cancelled (gateway ref {gateway_reference or 'n/a'}). "
            "Refund the customer or re-create the order.", now)
        _notify(conn, intent["user_id"], "Payment received after cancellation",
                "We received your payment after your order had expired. Our team will contact you about a "
                "refund or to restore the order.", now)
        return "late_payment"

    for order in orders:
        finalize_new_order(conn, order["id"], now)
    _notify(conn, intent["user_id"], "Payment received",
            f"We received your payment of {float(intent['amount']):,.0f} {intent['currency']}. Thank you!", now)
    return "paid"


def _complete_booking_payment(conn: PgConnection, intent: dict, gateway_reference: str | None,
                              was_failed: bool, now: str) -> str:
    ref = gateway_reference or intent["id"]
    booking = row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ?", (intent["booking_id"],)).fetchone())
    conn.execute(
        "UPDATE payments SET status = 'paid', reference = ?, gateway_transaction_id = ?, updated_at = ? "
        "WHERE booking_id = ? AND status IN ('pending', 'failed')",
        (ref, intent["gateway_transaction_id"], now, intent["booking_id"]))
    if booking is None or booking["status"] in ("cancelled", "declined"):
        _notify_admins(
            conn, "Payment received for cancelled booking",
            f"Payment {intent['id']} of {float(intent['amount']):,.0f} {intent['currency']} arrived for booking "
            f"{booking['booking_number'] if booking else 'n/a'} which is no longer active (gateway ref {ref}). "
            "Refund the customer.", now)
        _notify(conn, intent["user_id"], "Payment received after cancellation",
                "We received your payment but the booking is no longer active. Our team will contact you about a refund.", now)
        return "late_payment"
    conn.execute("UPDATE bookings SET payment_status = 'paid', updated_at = ? WHERE id = ?", (now, booking["id"]))
    _notify(conn, booking["vendor_id"], "Booking paid",
            f"{booking.get('customer_name') or 'The customer'} paid for booking {booking['booking_number']} "
            f"({booking['service_name']}).", now)
    _notify(conn, intent["user_id"], "Payment received",
            f"We received your payment of {float(intent['amount']):,.0f} {intent['currency']} for {booking['service_name']}.", now)
    return "paid"


def expire_stale_intents(conn: PgConnection, limit: int = 50) -> int:
    """Fail every pending intent past its deadline. Called lazily from the
    status endpoint and from checkout, since there is no background worker."""
    rows = conn.execute(
        "SELECT id FROM payment_intents WHERE status = 'pending' AND expires_at < ? ORDER BY expires_at LIMIT ?",
        (now_ms(), limit)).fetchall()
    expired = 0
    for row in rows:
        if fail_intent(conn, row["id"], "expired"):
            expired += 1
    if expired:
        conn.commit()
    return expired


def load_order_bundle(conn: PgConnection, order_id: str) -> dict:
    """An order with its items, payment row and delivery, as the receipt needs it."""
    from .payments import serialize_payment

    order = row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone())
    order["items"] = [dict(r) for r in conn.execute("SELECT * FROM order_items WHERE order_id = ?", (order_id,)).fetchall()]
    pay = conn.execute("SELECT * FROM payments WHERE order_id = ?", (order_id,)).fetchone()
    order["payment"] = serialize_payment(dict(pay)) if pay else None
    delivery = conn.execute("SELECT * FROM deliveries WHERE order_id = ?", (order_id,)).fetchone()
    order["delivery"] = dict(delivery) if delivery else None
    return order
