"""Vendor hub: application, products CRUD (own data only), CSV import bound to
the authenticated vendor, bookings management (real reschedule), orders, profile
and real stats. Every query is scoped to the authenticated vendor's id — this
fixes the old `usr-2` data-isolation leak."""

import csv
import io
import json

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File

from ..db import PgConnection, discounted_price, new_id, row_to_dict, utcnow_iso, vendor_category_ids, vendor_category_names
from ..payment_flow import cancel_pending_booking_payments, flag_cancelled_paid_booking, mark_cod_paid_if_due
from ..schemas import (
    BookingStatusIn,
    OrderStatusIn,
    ProductIn,
    VendorApplicationIn,
)
from ..security import get_current_user, get_db, require_approved_vendor, require_vendor_or_admin

router = APIRouter(prefix="/api/vendor", tags=["vendor"])

# An online order whose payment has not been confirmed yet must not be visible
# to, or fulfilled by, the vendor. Only paid online orders (and cash on delivery) count.
_VENDOR_VISIBLE = "NOT (payment_intent_id IS NOT NULL AND payment_status <> 'paid')"


def _profile_for_user(conn: PgConnection, user_id: str) -> dict | None:
    row = conn.execute("SELECT * FROM vendor_profiles WHERE user_id = ?", (user_id,)).fetchone()
    if row is None:
        return None
    p = dict(row)
    p["business_categories"] = vendor_category_names(conn, p["id"])
    p["business_category_ids"] = vendor_category_ids(conn, p["id"])
    return p


def _requested_categories(body) -> tuple[list[str], bool] | None:
    """Category items from the request, in priority order:

    - `category_ids`: list of taxonomy IDs (the multi-category wire format).
    - `business_categories`: list of category names (multi-category, names).
    - `business_category`: single legacy category name.

    Returns (items, by_id) where by_id is True for ID payloads, or None when
    the request carries no category payload at all. Duplicates are collapsed
    so a category can never be stored twice for one vendor."""
    if body.category_ids is not None:
        items = [str(i).strip() for i in body.category_ids if str(i).strip()]
        return (list(dict.fromkeys(items)), True)
    if body.business_categories is not None:
        names = [n.strip() for n in body.business_categories if n and n.strip()]
        return (list(dict.fromkeys(names)), False)
    if body.business_category:
        return ([body.business_category.strip()], False)
    return None


def _validate_categories(conn: PgConnection, items: list[str], by_id: bool) -> list[tuple[str, str]]:
    """Validate each requested category against the taxonomy. Returns
    (name, category_id) pairs. Raises 422 on unknown values so typos or
    tampered IDs never silently mislabel a business."""
    resolved = []
    for item in items:
        if by_id:
            cat = conn.execute("SELECT id, name FROM categories WHERE id = ?", (item,)).fetchone()
            if cat is None:
                raise HTTPException(status_code=422, detail=f"Unknown category id: {item}")
            resolved.append((cat["name"], cat["id"]))
        else:
            cat = conn.execute("SELECT id, name FROM categories WHERE name = ?", (item,)).fetchone()
            if cat is None:
                raise HTTPException(status_code=422, detail=f"Unknown category: {item}")
            resolved.append((cat["name"], cat["id"]))
    return resolved


def _replace_vendor_categories(conn: PgConnection, vendor_profile_id: str,
                               categories: list[tuple[str, str]]) -> str:
    """Rewrite the join table rows for a vendor profile. Returns the primary
    category name (the legacy single-string `business_category` value)."""
    conn.execute("DELETE FROM vendor_categories WHERE vendor_profile_id = ?", (vendor_profile_id,))
    conn.executemany(
        "INSERT INTO vendor_categories (vendor_profile_id, category_id) VALUES (?,?)",
        [(vendor_profile_id, cid) for _, cid in categories],
    )
    return categories[0][0] if categories else ""


def _product_payload(conn: PgConnection, product_id: str) -> dict:
    row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
    p = dict(row)
    for key in ("images", "specs", "availability_days", "availability_slots"):
        try:
            p[key] = json.loads(p[key]) if p[key] else ([] if key != "specs" else {})
        except (ValueError, TypeError):
            p[key] = [] if key != "specs" else {}
    p["discounted_price"] = discounted_price(p["price"], p.get("discount_pct"))
    return p


# ---------------------------------------------------------------------------
# Application & profile
# ---------------------------------------------------------------------------

@router.post("/apply")
def apply_vendor(body: VendorApplicationIn, user: dict = Depends(get_current_user),
                 conn: PgConnection = Depends(get_db)):
    existing = _profile_for_user(conn, user["id"])
    now = utcnow_iso()

    # A business can operate in one or more categories.
    requested = _requested_categories(body)
    if not requested:
        raise HTTPException(status_code=422, detail="Select at least one category.")
    categories = _validate_categories(conn, requested[0], requested[1])
    primary = categories[0][0] if categories else body.business_category

    if existing:
        if existing["approval_status"] == "approved":
            return {"ok": True, "message": "Your vendor profile is already approved.",
                    "vendor_status": "APPROVED"}
        if existing["approval_status"] == "pending":
            return {"ok": True, "message": "Your application is already under review.",
                    "vendor_status": "PENDING"}
        vp_id = existing["id"]
        conn.execute(
            """UPDATE vendor_profiles SET business_name = ?, business_description = ?,
               business_address = ?, business_category = ?, legal_permit = ?,
               legal_permit_status = 'Pending Verification', approval_status = 'pending',
               rejection_feedback = NULL, bank_name = ?, bank_routing = ?, bank_account = ?,
               mobile_money_provider = ?, mobile_money_number = ?,
               hours_mon_fri = ?, hours_sat = ?, hours_sun = ? WHERE user_id = ?""",
            (body.business_name, body.business_description, body.business_address,
             primary, body.legal_permit, body.bank_name, body.bank_routing,
             body.bank_account, body.mobile_money_provider, body.mobile_money_number,
             body.hours_mon_fri, body.hours_sat, body.hours_sun, user["id"]),
        )
    else:
        vp_id = new_id("vp")
        conn.execute(
            """INSERT INTO vendor_profiles (id, user_id, business_name, business_description,
               business_address, business_category, legal_permit, legal_permit_status,
               approval_status, bank_name, bank_routing, bank_account,
               mobile_money_provider, mobile_money_number, hours_mon_fri,
               hours_sat, hours_sun) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (vp_id, user["id"], body.business_name, body.business_description,
             body.business_address, primary, body.legal_permit,
             "Pending Verification", "pending", body.bank_name, body.bank_routing,
             body.bank_account, body.mobile_money_provider, body.mobile_money_number,
             body.hours_mon_fri, body.hours_sat, body.hours_sun),
        )
    _replace_vendor_categories(conn, vp_id, categories)
    conn.execute("UPDATE users SET vendor_status = 'PENDING' WHERE id = ?", (user["id"],))
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), "usr-4", "Vendor Application Submitted",
         f"{user.get('first_name','')} {user.get('last_name','')} ({user['email']}) submitted "
         f"an application for {body.business_name}.", 0, now),
    )
    conn.commit()
    return {"ok": True, "message": "Application submitted for review.", "vendor_status": "PENDING"}


@router.get("/application")
def application(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    profile = _profile_for_user(conn, user["id"])
    return {"vendor_status": user["vendor_status"], "profile": profile}


@router.get("/profile")
def vendor_profile(user: dict = Depends(require_approved_vendor),
                   conn: PgConnection = Depends(get_db)):
    profile = _profile_for_user(conn, user["id"]) or {}
    return {"profile": profile}


@router.put("/profile")
def update_vendor_profile(body: VendorApplicationIn, user: dict = Depends(require_approved_vendor),
                          conn: PgConnection = Depends(get_db)):
    # Category handling: replace the full set when the request carries one.
    primary = body.business_category
    requested = _requested_categories(body)
    if requested is not None:
        categories = _validate_categories(conn, requested[0], requested[1])
        primary = categories[0][0] if categories else body.business_category
        vp = conn.execute("SELECT id FROM vendor_profiles WHERE user_id = ?", (user["id"],)).fetchone()
        if vp is not None:
            _replace_vendor_categories(conn, vp["id"], categories)
    updates = {
        "business_name": body.business_name, "business_description": body.business_description,
        "business_address": body.business_address, "business_category": primary,
        "bank_name": body.bank_name, "bank_routing": body.bank_routing, "bank_account": body.bank_account,
        "mobile_money_provider": body.mobile_money_provider, "mobile_money_number": body.mobile_money_number,
        "hours_mon_fri": body.hours_mon_fri, "hours_sat": body.hours_sat, "hours_sun": body.hours_sun,
    }
    if body.pickup_lat is not None and body.pickup_lng is not None:
        updates["pickup_lat"] = body.pickup_lat
        updates["pickup_lng"] = body.pickup_lng
    sets = ", ".join(f"{k} = ?" for k in updates)
    conn.execute(f"UPDATE vendor_profiles SET {sets} WHERE user_id = ?", (*updates.values(), user["id"]))
    conn.commit()
    return {"profile": _profile_for_user(conn, user["id"])}


# ---------------------------------------------------------------------------
# Products (data isolation: always WHERE vendor_id = current vendor)
# ---------------------------------------------------------------------------

@router.get("/products")
def vendor_products(user: dict = Depends(require_approved_vendor),
                    conn: PgConnection = Depends(get_db)):
    rows = conn.execute("SELECT * FROM products WHERE vendor_id = ? ORDER BY created_at DESC",
                        (user["id"],)).fetchall()
    return {"products": [_product_payload(conn, r["id"]) for r in rows]}


@router.post("/products", status_code=201)
def create_product(body: ProductIn, user: dict = Depends(require_approved_vendor),
                   conn: PgConnection = Depends(get_db)):
    category = conn.execute("SELECT name FROM categories WHERE id = ?", (body.category_id,)).fetchone()
    category_name = category["name"] if category else "Uncategorized"
    now = utcnow_iso()
    pid = new_id("prod")
    conn.execute(
        """INSERT INTO products (id, vendor_id, vendor_name, category_id, category_name,
           type, name, description, price, discount_pct, pricing_type, stock_quantity, unit,
           duration_minutes, availability_days, availability_slots, images, specs,
           status, is_featured, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (pid, user["id"], user.get("username", "Vendor"), body.category_id, category_name,
         body.type, body.name, body.description, body.price, body.discount_pct, body.pricing_type,
         body.stock_quantity, body.unit, body.duration_minutes,
         json.dumps(body.availability_days), json.dumps(body.availability_slots),
         json.dumps(body.images), json.dumps(body.specs), body.status,
         1 if body.is_featured else 0, now, now),
    )
    conn.commit()
    return {"product": _product_payload(conn, pid)}


def _get_own_product(conn: PgConnection, product_id: str, vendor_id: str) -> dict:
    row = conn.execute("SELECT * FROM products WHERE id = ? AND vendor_id = ?",
                       (product_id, vendor_id)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Product not found.")
    return dict(row)


@router.put("/products/{product_id}")
def update_product(product_id: str, body: ProductIn, user: dict = Depends(require_approved_vendor),
                   conn: PgConnection = Depends(get_db)):
    _get_own_product(conn, product_id, user["id"])
    category = conn.execute("SELECT name FROM categories WHERE id = ?", (body.category_id,)).fetchone()
    category_name = category["name"] if category else "Uncategorized"
    conn.execute(
        """UPDATE products SET category_id = ?, category_name = ?, type = ?, name = ?,
           description = ?, price = ?, discount_pct = ?, pricing_type = ?, stock_quantity = ?, unit = ?,
           duration_minutes = ?, availability_days = ?, availability_slots = ?, images = ?,
           specs = ?, status = ?, is_featured = ?, updated_at = ? WHERE id = ? AND vendor_id = ?""",
        (body.category_id, category_name, body.type, body.name, body.description,
         body.price, body.discount_pct, body.pricing_type, body.stock_quantity, body.unit,
         body.duration_minutes, json.dumps(body.availability_days),
         json.dumps(body.availability_slots), json.dumps(body.images),
         json.dumps(body.specs), body.status, 1 if body.is_featured else 0,
         utcnow_iso(), product_id, user["id"]),
    )
    conn.commit()
    return {"product": _product_payload(conn, product_id)}


@router.delete("/products/{product_id}")
def delete_product(product_id: str, user: dict = Depends(require_approved_vendor),
                   conn: PgConnection = Depends(get_db)):
    _get_own_product(conn, product_id, user["id"])
    conn.execute("DELETE FROM products WHERE id = ? AND vendor_id = ?", (product_id, user["id"]))
    conn.execute("DELETE FROM cart_items WHERE product_id = ?", (product_id,))
    conn.commit()
    return {"ok": True}


@router.post("/products/import", status_code=201)
async def import_products(file: UploadFile = File(...), user: dict = Depends(require_approved_vendor),
                          conn: PgConnection = Depends(get_db)):
    """CSV import. Rows are always attributed to the authenticated vendor
    (never a hardcoded demo id). Expected headers:
    name, price, category_name, type, stock_quantity, description, images (|),
    status."""
    raw = (await file.read()).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))
    required = {"name", "price"}
    if not reader.fieldnames or not required.issubset({h.strip().lower() for h in reader.fieldnames}):
        raise HTTPException(status_code=422, detail="CSV must include at least 'name' and 'price' columns.")

    now = utcnow_iso()
    created = 0
    for row in reader:
        name = (row.get("name") or "").strip()
        price = (row.get("price") or "").strip()
        if not name or not price:
            continue
        try:
            price_f = float(price)
        except ValueError:
            continue
        cat_name = (row.get("category_name") or "Uncategorized").strip()
        cat = conn.execute("SELECT id FROM categories WHERE name = ?", (cat_name,)).fetchone()
        cat_id = cat["id"] if cat else "cat-1"
        type_ = (row.get("type") or "product").strip().lower()
        if type_ not in ("product", "service"):
            type_ = "product"
        stock = 0
        try:
            stock = int(float((row.get("stock_quantity") or "0").strip()))
        except ValueError:
            stock = 0
        images = [u.strip() for u in (row.get("images") or "").split("|") if u.strip()]
        status = (row.get("status") or "active").strip().lower()
        if status not in ("active", "inactive"):
            status = "active"
        pid = new_id("prod")
        conn.execute(
            """INSERT INTO products (id, vendor_id, vendor_name, category_id, category_name,
               type, name, description, price, pricing_type, stock_quantity, images,
               status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (pid, user["id"], user.get("username", "Vendor"), cat_id, cat_name,
             type_, name, (row.get("description") or "").strip(), price_f, "fixed",
             stock, json.dumps(images), status, now, now),
        )
        created += 1
    conn.commit()
    return {"ok": True, "created": created}


# ---------------------------------------------------------------------------
# Bookings management
# ---------------------------------------------------------------------------

@router.get("/bookings")
def vendor_bookings(user: dict = Depends(require_approved_vendor),
                    conn: PgConnection = Depends(get_db)):
    rows = conn.execute("SELECT * FROM bookings WHERE vendor_id = ? ORDER BY created_at DESC",
                        (user["id"],)).fetchall()
    return {"bookings": [dict(r) for r in rows]}


@router.patch("/bookings/{booking_id}")
def update_booking(booking_id: str, body: BookingStatusIn,
                   user: dict = Depends(require_approved_vendor),
                   conn: PgConnection = Depends(get_db)):
    booking = row_to_dict(conn.execute(
        "SELECT * FROM bookings WHERE id = ? AND vendor_id = ?", (booking_id, user["id"])).fetchone())
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    now = utcnow_iso()
    if body.status == "confirmed":
        conn.execute("UPDATE bookings SET status = 'confirmed', updated_at = ? WHERE id = ?",
                     (now, booking_id))
    elif body.status == "declined":
        if booking["payment_status"] == "paid":
            raise HTTPException(status_code=409, detail="A paid booking must be refunded before declining.")
        conn.execute("UPDATE bookings SET status = 'declined', decline_reason = ?, updated_at = ? WHERE id = ?",
                     (body.decline_reason or "Vendor unavailable", now, booking_id))
    elif body.status == "cancelled":
        cancel_pending_booking_payments(conn, booking_id)
        flag_cancelled_paid_booking(conn, booking, now)
        conn.execute("UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?",
                     (now, booking_id))
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), booking["customer_id"], f"Booking {booking['status']}",
         f"Your booking {booking['booking_number']} for {booking['service_name']} is now {body.status}.",
         0, now),
    )
    conn.commit()
    updated = row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone())
    return {"booking": updated}


@router.post("/bookings/{booking_id}/reschedule")
def reschedule_booking(booking_id: str, new_date: str, new_slot: str,
                       user: dict = Depends(require_approved_vendor),
                       conn: PgConnection = Depends(get_db)):
    """Real reschedule: updates the confirmed/pending booking's date & slot and
    notifies the customer (replaces the old no-op 'Reschedule' button)."""
    booking = row_to_dict(conn.execute(
        "SELECT * FROM bookings WHERE id = ? AND vendor_id = ?", (booking_id, user["id"])).fetchone())
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    if booking["status"] not in ("pending", "confirmed"):
        raise HTTPException(status_code=409, detail="Only pending or confirmed bookings can be rescheduled.")
    if not new_date or not new_slot:
        raise HTTPException(status_code=422, detail="New date and time slot are required.")
    now = utcnow_iso()
    conn.execute("UPDATE bookings SET booking_date = ?, time_slot = ?, updated_at = ? WHERE id = ?",
                 (new_date, new_slot, now, booking_id))
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), booking["customer_id"], "Booking Rescheduled",
         f"{booking['service_name']} moved to {new_date} at {new_slot}.", 0, now),
    )
    conn.commit()
    return {"booking": row_to_dict(conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone())}


# ---------------------------------------------------------------------------
# Orders & stats (vendor scoped)
# ---------------------------------------------------------------------------

@router.get("/orders")
def vendor_orders(user: dict = Depends(require_approved_vendor),
                  conn: PgConnection = Depends(get_db)):
    rows = conn.execute(f"SELECT * FROM orders WHERE vendor_id = ? AND {_VENDOR_VISIBLE} ORDER BY created_at DESC",
                        (user["id"],)).fetchall()
    orders = []
    for r in rows:
        o = dict(r)
        o["items"] = [dict(x) for x in conn.execute(
            "SELECT * FROM order_items WHERE order_id = ?", (o["id"],)).fetchall()]
        orders.append(o)
    return {"orders": orders}


@router.patch("/orders/{order_id}")
def update_order_status(order_id: str, body: OrderStatusIn,
                        user: dict = Depends(require_approved_vendor),
                        conn: PgConnection = Depends(get_db)):
    order = row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ? AND vendor_id = ?",
                                     (order_id, user["id"])).fetchone())
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found.")
    if order["order_status"] == "cancelled":
        raise HTTPException(status_code=409, detail="Cancelled orders cannot be updated.")
    if order.get("payment_intent_id") and order["payment_status"] != "paid":
        raise HTTPException(status_code=409, detail="This order is still awaiting payment.")
    now = utcnow_iso()
    conn.execute("UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?",
                 (body.status, now, order_id))
    if body.status == "delivered":
        mark_cod_paid_if_due(conn, order_id, now)
    if body.status == "cancelled" and order["payment_status"] == "paid":
        # Refund ledger entry.
        conn.execute("UPDATE payments SET status = 'refunded', updated_at = ? WHERE order_id = ?",
                     (now, order_id))
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), order["customer_id"], f"Order {body.status}",
         f"Your order {order['order_number']} is now {body.status}.", 0, now),
    )
    conn.commit()
    return {"order": row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone())}


@router.get("/stats")
def vendor_stats(user: dict = Depends(require_approved_vendor),
                 conn: PgConnection = Depends(get_db)):
    """Real aggregates from live data (no fabricated numbers)."""
    now = utcnow_iso()
    products = conn.execute("SELECT COUNT(*) c FROM products WHERE vendor_id = ?", (user["id"],)).fetchone()["c"]
    orders = conn.execute(f"SELECT COUNT(*) c FROM orders WHERE vendor_id = ? AND {_VENDOR_VISIBLE}",
                          (user["id"],)).fetchone()["c"]
    revenue = conn.execute(
        "SELECT COALESCE(SUM(total_amount),0) s FROM orders WHERE vendor_id = ? AND payment_status = 'paid' "
        "AND order_status != 'cancelled'", (user["id"],)).fetchone()["s"]
    pending_orders = conn.execute(
        f"SELECT COUNT(*) c FROM orders WHERE vendor_id = ? AND order_status = 'processing' AND {_VENDOR_VISIBLE}",
        (user["id"],)).fetchone()["c"]
    bookings = conn.execute("SELECT COUNT(*) c FROM bookings WHERE vendor_id = ? AND status = 'pending'",
                            (user["id"],)).fetchone()["c"]
    low_stock = conn.execute(
        "SELECT COUNT(*) c FROM products WHERE vendor_id = ? AND type = 'product' AND stock_quantity <= 5",
        (user["id"],)).fetchone()["c"]
    return {
        "products": products, "orders": orders, "revenue": round(revenue, 2),
        "pendingOrders": pending_orders, "pendingBookings": bookings, "lowStock": low_stock,
        "generatedAt": now,
    }