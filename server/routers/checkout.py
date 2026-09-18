"""Checkout & payments ledger.

Server-authoritative totals (fixes the old display-vs-charge mismatch), per
vendor order splitting (fixes the old cart[0]-attribution bug), real shipping
address capture, stock decrement, and an explicit payments ledger. Live
payment providers raise a clear error until credentials are configured.
"""

import json

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..db import PgConnection, find_nearest_available_driver, new_id, row_to_dict, utcnow_iso
from ..payments import PaymentNotConfiguredError, get_gateway, serialize_payment
from ..schemas import CheckoutIn
from ..security import get_current_user, get_db
from .cart import cart_items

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
    return {
        "items": items,
        "count": sum(i["quantity"] for i in items),
        "totals": totals,
        "by_vendor": by_vendor,
        "currency": settings.currency,
        "freeShippingThreshold": settings.free_shipping_threshold,
        "shippingFee": settings.shipping_fee,
        "taxRate": settings.tax_rate,
        "paymentProvider": settings.payment_provider,
        "sandboxMode": settings.payment_provider in ("sandbox", "test", "local", ""),
    }


@router.post("", status_code=201)
def place_order(body: CheckoutIn, user: dict = Depends(get_current_user),
                conn: PgConnection = Depends(get_db)):
    items = cart_items(conn, user["id"])
    if not items:
        raise HTTPException(status_code=400, detail="Your cart is empty.")
    if not body.shipping_street.strip() or not body.shipping_city.strip():
        raise HTTPException(status_code=422, detail="Shipping address is required.")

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

    gateway = get_gateway()
    customer_name = (user.get("first_name") or "") + " " + (user.get("last_name") or "")
    now = utcnow_iso()

    created_order_ids: list[str] = []

    try:
        for vendor_id, vitems in by_vendor.items():
            subtotal = round(sum(i["line_total"] for i in vitems), 2)
            savings = round(sum(_item_savings(i) for i in vitems), 2)
            totals = compute_order_totals(subtotal, savings)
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
                   shipping_postal, shipping_phone, dropoff_lat, dropoff_lng, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (order_id, order_number, user["id"], customer_name.strip(), vendor_id,
                 vendor_name, "processing", "pending", body.payment_method,
                 totals["subtotal"], totals["tax_amount"], totals["shipping_fee"],
                 totals["discount_amount"],
                 totals["total_amount"], body.shipping_recipient.strip(), body.shipping_street.strip(),
                 body.shipping_city.strip(), body.shipping_state.strip(), body.shipping_postal.strip(),
                 body.shipping_phone.strip(), body.dropoff_lat, body.dropoff_lng, now, now),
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

            # Charge this order through the configured gateway (sandbox by default).
            try:
                result = gateway.charge(totals["total_amount"], settings.currency, user, order_number)
                pay_status, pay_ref = result.status, result.reference
                gateway_tx, raw_meta = result.gateway_transaction_id, result.raw
            except PaymentNotConfiguredError as exc:
                raise HTTPException(status_code=503, detail=str(exc)) from exc

            payment_id = new_id("pay")
            conn.execute(
                """INSERT INTO payments (id, order_id, user_id, amount, currency, provider,
                   status, reference, gateway_transaction_id, metadata, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (payment_id, order_id, user["id"], totals["total_amount"], settings.currency,
                 gateway.name, pay_status, pay_ref, gateway_tx, json.dumps(raw_meta), now, now),
            )
            conn.execute(
                "UPDATE orders SET payment_status = ?, payment_reference = ? WHERE id = ?",
                (pay_status, pay_ref, order_id),
            )
            conn.execute(
                """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
                   VALUES (?,?,?,?,?,?)""",
                (new_id("notif"), vendor_id, "New Order Received",
                 f"{customer_name.strip()} placed order {order_number} for TZS {totals['total_amount']:,.0f}.", 0, now),
            )

            # Create the delivery record and try to auto-assign the nearest
            # online driver immediately. If none is available right now, it
            # is left 'pending_assignment' for the driver self-claim pool.
            vendor_loc = conn.execute(
                "SELECT pickup_lat, pickup_lng FROM vendor_profiles WHERE user_id = ?",
                (vendor_id,)).fetchone()
            pickup_lat = vendor_loc["pickup_lat"] if vendor_loc else None
            pickup_lng = vendor_loc["pickup_lng"] if vendor_loc else None
            delivery_id = new_id("dlv")
            driver_id = find_nearest_available_driver(conn, pickup_lat, pickup_lng)
            delivery_status = "assigned" if driver_id else "pending_assignment"
            conn.execute(
                """INSERT INTO deliveries (id, order_id, driver_id, status, pickup_lat, pickup_lng,
                   dropoff_lat, dropoff_lng, delivery_fee, assigned_at, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (delivery_id, order_id, driver_id, delivery_status, pickup_lat, pickup_lng,
                 body.dropoff_lat, body.dropoff_lng, totals["shipping_fee"],
                 now if driver_id else None, now, now),
            )
            if driver_id:
                conn.execute(
                    """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
                       VALUES (?,?,?,?,?,?)""",
                    (new_id("notif"), driver_id, "New Delivery Assigned",
                     f"You've been assigned to deliver order {order_number}.", 0, now),
                )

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
        raise HTTPException(status_code=500, detail="Checkout failed: " + str(exc)) from exc

    final_orders = []
    for oid in created_order_ids:
        order = row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone())
        order["items"] = [dict(r) for r in conn.execute(
            "SELECT * FROM order_items WHERE order_id = ?", (oid,)).fetchall()]
        order["payment"] = serialize_payment(dict(conn.execute(
            "SELECT * FROM payments WHERE order_id = ?", (oid,)).fetchone()))
        delivery = conn.execute("SELECT * FROM deliveries WHERE order_id = ?", (oid,)).fetchone()
        order["delivery"] = dict(delivery) if delivery else None
        final_orders.append(order)

    return {"orders": final_orders, "sandboxMode": gateway.name == "sandbox",
            "gatewayNote": "Test/demo transaction - no real money moved." if gateway.name == "sandbox" else None}