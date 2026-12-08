"""Checkout & payments ledger.

Server-authoritative totals (fixes the old display-vs-charge mismatch), per
vendor order splitting (fixes the old cart[0]-attribution bug), real shipping
address capture, stock decrement, and an explicit payments ledger.

Three payment paths:

* sandbox (local development): the order is charged and marked paid at once.
* cash on delivery: the order is confirmed at once, payment stays pending
  until the driver delivers it.
* online mobile money (AzamPay): the orders are created awaiting payment, one
  payment prompt is sent to the customer's phone for the whole cart, and the
  orders only become paid when AzamPay's verified callback arrives
  (routers/payments.py). A refused or expired payment cancels the orders,
  returns the stock and puts the items back in the cart.
* hosted checkout (Pesapal): the same reservation, but the customer is sent to
  Pesapal's payment page (mobile money or card). The orders become paid only
  when Pesapal's own status API confirms the payment (routers/payments.py).
"""

import json
import logging

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..db import PgConnection, new_id, now_ms, utcnow_iso
from ..payment_flow import (
    expire_stale_intents,
    finalize_new_order,
    load_order_bundle,
    send_payment_prompt,
    start_hosted_checkout,
)
from ..payments import (
    AZAMPAY_MAX_AMOUNT,
    MNO_PROVIDERS,
    PaymentGatewayError,
    PaymentNotConfiguredError,
    get_gateway,
    is_test_mode,
    mask_msisdn,
    normalize_msisdn,
    public_payment_config,
    whole_tzs,
)
from ..schemas import CheckoutIn
from ..security import get_current_user, get_db, rate_limited
from .cart import cart_items

logger = logging.getLogger("agiza_nyumbani.payments")

router = APIRouter(prefix="/api/checkout", tags=["checkout"])


def _item_savings(it: dict) -> float:
    """Total saved on one cart line from its vendor-set listing discount
    (product.discount_pct) — there is no customer-facing promo code; a
    discount is something the vendor sets directly on the listing."""
    return round((it["price"] - it["unit_price"]) * it["quantity"], 2)


def compute_order_totals(subtotal: float, savings: float = 0.0) -> dict:
    """`subtotal` is already net of any vendor listing discounts (see
    cart.py::cart_items — each line uses the discounted unit price). `savings`
    is informational only (what to show the customer as "you saved X"), not
    subtracted again here."""
    tax = round(subtotal * settings.tax_rate, 2)
    shipping = 0.0 if subtotal > settings.free_shipping_threshold else settings.shipping_fee
    total = round(subtotal + tax + shipping, 2)
    return {
        "subtotal": round(subtotal, 2),
        "tax_amount": round(tax, 2),
        "shipping_fee": round(shipping, 2),
        "discount_amount": round(savings, 2),
        "total_amount": round(total, 2),
    }


@router.get("/summary")
def checkout_summary(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    items = cart_items(conn, user["id"])
    if not items:
        raise HTTPException(status_code=400, detail="Your cart is empty.")
    subtotal = round(sum(i["line_total"] for i in items), 2)
    savings = round(sum(_item_savings(i) for i in items), 2)
    totals = compute_order_totals(subtotal, savings)
    # Per-vendor split shipping preview.
    by_vendor: dict[str, dict] = {}
    for it in items:
        v = by_vendor.setdefault(it["vendor_id"], {"vendor_name": it["vendor_name"], "items": [], "subtotal": 0.0, "savings": 0.0})
        v["items"].append(it)
        v["subtotal"] = round(v["subtotal"] + it["line_total"], 2)
        v["savings"] = round(v["savings"] + _item_savings(it), 2)
    for v in by_vendor.values():
        t = compute_order_totals(v["subtotal"], v["savings"])
        v["shipping_fee"] = t["shipping_fee"]
        v["total_amount"] = t["total_amount"]
    grand_total = round(sum(v["total_amount"] for v in by_vendor.values()), 2)
    return {
        "items": items,
        "count": sum(i["quantity"] for i in items),
        "totals": totals,
        "by_vendor": by_vendor,
        "chargeAmount": whole_tzs(grand_total),
        "currency": settings.currency,
        "freeShippingThreshold": settings.free_shipping_threshold,
        "shippingFee": settings.shipping_fee,
        "taxRate": settings.tax_rate,
        **public_payment_config(),
    }


def _validate_payment_choice(body: CheckoutIn) -> tuple[str, str | None, str | None]:
    """Returns (mode, msisdn, mobile_provider) where mode is
    ``sandbox`` | ``cash`` | ``online`` (phone prompt) | ``hosted`` (provider page)."""
    if settings.payment_provider == "pesapal":
        if body.payment_method == "cash_delivery":
            if not settings.cash_on_delivery_enabled:
                raise HTTPException(status_code=422, detail="Cash on delivery is not available.")
            return "cash", None, None
        if body.payment_method != "pesapal":
            raise HTTPException(status_code=422, detail="Please choose Pesapal or cash on delivery.")
        return "hosted", None, None
    if settings.payment_provider != "azampay":
        return "sandbox", None, None
    if body.payment_method == "cash_delivery":
        if not settings.cash_on_delivery_enabled:
            raise HTTPException(status_code=422, detail="Cash on delivery is not available.")
        return "cash", None, None
    if body.payment_method != "mobile_money":
        raise HTTPException(status_code=422, detail="Please choose mobile money or cash on delivery.")
    if body.mobile_provider not in MNO_PROVIDERS:
        raise HTTPException(status_code=422, detail="Please choose your mobile-money network.")
    msisdn = normalize_msisdn(body.mobile_number)
    if msisdn is None:
        raise HTTPException(status_code=422, detail="Enter a valid Tanzanian mobile number, for example 0712 345 678.")
    return "online", msisdn, body.mobile_provider


@router.post("", status_code=201,
             dependencies=[Depends(rate_limited("checkout", settings.rate_limit_checkout_per_minute))])
def place_order(body: CheckoutIn, user: dict = Depends(get_current_user),
                conn: PgConnection = Depends(get_db)):
    # Hand back stock held by abandoned payments before checking availability.
    expire_stale_intents(conn)

    # One checkout at a time per customer. A double-click or a retry while the
    # first request is still running waits here, then finds the cart empty,
    # instead of creating a second set of orders and a second payment prompt.
    conn.execute("SELECT pg_advisory_xact_lock(hashtext(?))", (f"checkout:{user['id']}",))

    items = cart_items(conn, user["id"])
    if not items:
        raise HTTPException(status_code=400, detail="Your cart is empty.")
    if not body.shipping_street.strip() or not body.shipping_city.strip():
        raise HTTPException(status_code=422, detail="Shipping address is required.")

    mode, msisdn, mobile_provider = _validate_payment_choice(body)

    gateway = None
    if mode != "cash":
        try:
            gateway = get_gateway()
        except PaymentNotConfiguredError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    # Group by vendor -> one order per vendor (real multi-vendor support).
    by_vendor: dict[str, list[dict]] = {}
    for it in items:
        by_vendor.setdefault(it["vendor_id"], []).append(it)

    # Stock validation before any mutation.
    for it in items:
        product = conn.execute("SELECT type, stock_quantity, name FROM products WHERE id = ?",
                               (it["product_id"],)).fetchone()
        if product is None:
            raise HTTPException(status_code=400, detail=f"Product {it['name']} is no longer available.")
        if product["type"] == "product" and product["stock_quantity"] < it["quantity"]:
            raise HTTPException(status_code=409, detail=f"Only {product['stock_quantity']} of {product['name']} left in stock.")

    vendor_totals: dict[str, dict] = {}
    for vendor_id, vitems in by_vendor.items():
        subtotal = round(sum(i["line_total"] for i in vitems), 2)
        savings = round(sum(_item_savings(i) for i in vitems), 2)
        vendor_totals[vendor_id] = compute_order_totals(subtotal, savings)

    customer_name = (user.get("first_name") or "") + " " + (user.get("last_name") or "")
    now = utcnow_iso()
    created_order_ids: list[str] = []
    intent_id = None
    charge_amount = 0

    if mode in ("online", "hosted"):
        charge_amount = whole_tzs(sum(t["total_amount"] for t in vendor_totals.values()))
        if charge_amount < 1:
            raise HTTPException(status_code=422, detail="This order has nothing to pay.")
        if mode == "online" and charge_amount > AZAMPAY_MAX_AMOUNT:
            raise HTTPException(
                status_code=422,
                detail=f"Mobile-money payments are limited to TZS {AZAMPAY_MAX_AMOUNT:,}. "
                       "Please split your order or choose cash on delivery.")

    try:
        if mode in ("online", "hosted"):
            intent_id = new_id("pi")
            ttl = settings.pesapal_intent_ttl_minutes if mode == "hosted" else settings.payment_intent_ttl_minutes
            conn.execute(
                """INSERT INTO payment_intents (id, user_id, provider, channel, msisdn_masked, amount, currency,
                   status, expires_at, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (intent_id, user["id"], gateway.name, mobile_provider or gateway.name,
                 mask_msisdn(msisdn) if msisdn else None, charge_amount,
                 settings.currency, "pending", now_ms() + ttl * 60_000, now, now),
            )

        for vendor_id, vitems in by_vendor.items():
            totals = vendor_totals[vendor_id]
            vendor = conn.execute("SELECT vp.business_name AS vendor_name FROM users u "
                                  "LEFT JOIN vendor_profiles vp ON vp.user_id = u.id WHERE u.id = ?",
                                  (vendor_id,)).fetchone()
            vendor_name = (vendor["vendor_name"] if vendor else None) or "Vendor"
            order_id = new_id("ord")
            order_number = "ORD-" + str(90000 + int(order_id.split("-")[1], 16) % 100000)

            conn.execute(
                """INSERT INTO orders (id, order_number, customer_id, customer_name, vendor_id,
                   vendor_name, order_status, payment_status, payment_method, subtotal,
                   tax_amount, shipping_fee, discount_amount, total_amount,
                   shipping_recipient, shipping_street, shipping_city, shipping_state,
                   shipping_postal, shipping_phone, dropoff_lat, dropoff_lng, payment_intent_id,
                   created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (order_id, order_number, user["id"], customer_name.strip(), vendor_id,
                 vendor_name, "processing", "pending", body.payment_method,
                 totals["subtotal"], totals["tax_amount"], totals["shipping_fee"],
                 totals["discount_amount"],
                 totals["total_amount"], body.shipping_recipient.strip(), body.shipping_street.strip(),
                 body.shipping_city.strip(), body.shipping_state.strip(), body.shipping_postal.strip(),
                 body.shipping_phone.strip(), body.dropoff_lat, body.dropoff_lng, intent_id, now, now),
            )
            for it in vitems:
                conn.execute(
                    """INSERT INTO order_items (order_id, product_id, name, price, original_price, quantity, thumb)
                       VALUES (?,?,?,?,?,?,?)""",
                    (order_id, it["product_id"], it["name"], it["unit_price"],
                     it["price"] if it["price"] != it["unit_price"] else None, it["quantity"],
                     it["images"][0] if it["images"] else ""),
                )
                if it["type"] == "product":
                    conn.execute("UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ?",
                                 (it["quantity"], it["product_id"]))

            payment_id = new_id("pay")
            if mode == "sandbox":
                # Local development only: the sandbox gateway "charges" instantly.
                result = gateway.charge(totals["total_amount"], settings.currency, user, order_number)
                pay_status, pay_ref = result.status, result.reference
                gateway_tx, raw_meta, provider_name = result.gateway_transaction_id, result.raw, gateway.name
            elif mode == "cash":
                pay_status, pay_ref, gateway_tx, provider_name = "pending", None, None, "cash"
                raw_meta = {"method": "cash_delivery"}
            else:
                pay_status, pay_ref, gateway_tx, provider_name = "pending", intent_id, None, gateway.name
                raw_meta = {"intent_id": intent_id, "network": mobile_provider or gateway.name}

            conn.execute(
                """INSERT INTO payments (id, order_id, user_id, amount, currency, provider,
                   status, reference, gateway_transaction_id, metadata, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (payment_id, order_id, user["id"], totals["total_amount"], settings.currency, provider_name,
                 pay_status, pay_ref, gateway_tx, json.dumps(raw_meta), now, now),
            )
            conn.execute(
                "UPDATE orders SET payment_status = ?, payment_reference = ? WHERE id = ?",
                (pay_status, pay_ref, order_id),
            )
            if mode in ("sandbox", "cash"):
                # Confirmed now (sandbox paid, or cash on delivery): notify the vendor and dispatch.
                finalize_new_order(conn, order_id, now)

            created_order_ids.append(order_id)

        # Remove purchased items from the cart.
        product_ids = [it["product_id"] for it in items]
        placeholders = ",".join("?" for _ in product_ids)
        conn.execute(f"DELETE FROM cart_items WHERE user_id = ? AND product_id IN ({placeholders})",
                     [user["id"], *product_ids])

        # Save shipping address to profile when requested.
        if body.save_address:
            conn.execute("UPDATE users SET address = ?, city = ?, state = ?, postal_code = ?, phone = ? WHERE id = ?",
                         (body.shipping_street.strip(), body.shipping_city.strip(),
                          body.shipping_state.strip(), body.shipping_postal.strip(),
                          body.shipping_phone.strip(), user["id"]))

        conn.commit()
    except HTTPException:
        conn.rollback()
        raise
    except Exception as exc:
        conn.rollback()
        logger.exception("Checkout failed for user %s", user["id"])
        raise HTTPException(status_code=500, detail="Checkout failed. Please try again.") from exc

    payment_info: dict = {"status": "pending" if mode != "sandbox" else "paid", "provider": gateway.name if gateway else "cash"}
    if mode == "online":
        # Orders are committed and awaiting payment. Now send the payment prompt.
        # This happens after the commit so a crash can never charge someone for
        # an order that does not exist.
        try:
            send_payment_prompt(conn, gateway, intent_id, charge_amount, msisdn, mobile_provider)
        except PaymentGatewayError as exc:
            raise HTTPException(status_code=502, detail=exc.user_message) from exc
        payment_info.update({
            "intentId": intent_id,
            "network": mobile_provider,
            "phone": mask_msisdn(msisdn),
            "amount": charge_amount,
            "expiresInSeconds": settings.payment_intent_ttl_minutes * 60,
        })
    elif mode == "hosted":
        # The customer pays on Pesapal's page; send them there. Again only
        # after the commit, for the same reason.
        try:
            redirect_url = start_hosted_checkout(
                conn, gateway, intent_id, charge_amount,
                customer={"email": user.get("email"), "phone": body.shipping_phone or user.get("phone"),
                          "first_name": user.get("first_name"), "last_name": user.get("last_name")},
                description=f"Agiza Nyumbani order ({len(created_order_ids)} vendor{'s' if len(created_order_ids) != 1 else ''})",
                return_url=f"{settings.public_base_url}/?payment_intent={intent_id}")
        except PaymentGatewayError as exc:
            raise HTTPException(status_code=502, detail=exc.user_message) from exc
        payment_info.update({
            "intentId": intent_id,
            "redirectUrl": redirect_url,
            "amount": charge_amount,
            "expiresInSeconds": settings.pesapal_intent_ttl_minutes * 60,
        })

    final_orders = [load_order_bundle(conn, oid) for oid in created_order_ids]
    test_mode = is_test_mode()
    return {"orders": final_orders, "sandboxMode": test_mode, "payment": payment_info,
            "gatewayNote": "Test/demo transaction - no real money moved." if test_mode else None}
