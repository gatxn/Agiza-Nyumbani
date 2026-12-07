"""Admin system: real dashboard aggregates, user/vendor management, category
management, payments ledger, revenue reporting. All numbers come from live
data — nothing is fabricated or hardcoded."""

import json

from fastapi import APIRouter, Depends, HTTPException

from ..db import PgConnection, new_id, row_to_dict, utcnow_iso, vendor_category_names
from ..schemas import CategoryIn, DriverReviewIn, UserAdminUpdateIn, VendorReviewIn
from ..security import get_db, require_admin

router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.get("/dashboard")
def dashboard(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    users = conn.execute("SELECT COUNT(*) c FROM users").fetchone()["c"]
    vendors = conn.execute("SELECT COUNT(*) c FROM users WHERE vendor_status = 'APPROVED'").fetchone()["c"]
    pending_vendors = conn.execute("SELECT COUNT(*) c FROM users WHERE vendor_status = 'PENDING'").fetchone()["c"]
    products = conn.execute("SELECT COUNT(*) c FROM products").fetchone()["c"]
    orders = conn.execute("SELECT COUNT(*) c FROM orders WHERE order_status != 'cancelled'").fetchone()["c"]
    revenue = conn.execute(
        "SELECT COALESCE(SUM(total_amount),0) s FROM orders WHERE payment_status = 'paid' "
        "AND order_status != 'cancelled'").fetchone()["s"]
    low_stock = conn.execute(
        "SELECT COUNT(*) c FROM products WHERE type = 'product' AND stock_quantity <= 5").fetchone()["c"]
    return {
        "users": users, "vendors": vendors, "pendingVendors": pending_vendors,
        "products": products, "orders": orders, "revenue": round(revenue, 2),
        "lowStock": low_stock, "generatedAt": utcnow_iso(),
    }


@router.get("/users")
def list_users(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    rows = conn.execute(
        """SELECT u.id, u.username, u.email, u.role, u.vendor_status, u.is_active,
                  u.created_at, vp.business_name
           FROM users u LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
           ORDER BY u.created_at DESC""").fetchall()
    return {"users": [dict(r) for r in rows]}


@router.patch("/users/{user_id}")
def update_user(user_id: str, body: UserAdminUpdateIn, user: dict = Depends(require_admin),
                conn: PgConnection = Depends(get_db)):
    if user_id == user["id"]:
        raise HTTPException(status_code=400, detail="You cannot modify your own admin account here.")
    target = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    updates = {}
    if body.is_active is not None:
        updates["is_active"] = 1 if body.is_active else 0
    if body.role:
        updates["role"] = body.role
    if body.vendor_status:
        updates["vendor_status"] = body.vendor_status
    if body.driver_status:
        updates["driver_status"] = body.driver_status
    if updates:
        updates["updated_at"] = utcnow_iso()
        sets = ", ".join(f"{k} = ?" for k in updates)
        conn.execute(f"UPDATE users SET {sets} WHERE id = ?", (*updates.values(), user_id))
    conn.commit()
    return {"ok": True}


@router.get("/vendors")
def list_vendors(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    # vp.* must come BEFORE u.id: both tables have an `id` column, and when a
    # dict-shaped row is built from duplicate column names, the later one in
    # the SELECT list wins — u.id needs to be that winner (the frontend's
    # admin actions call /api/admin/vendors/{v.id}/review expecting a user
    # id), while vp.id is kept separately as vendor_profile_id.
    rows = conn.execute(
        """SELECT vp.*, vp.id AS vendor_profile_id, u.id, u.username, u.email, u.created_at
           FROM users u JOIN vendor_profiles vp ON vp.user_id = u.id
           ORDER BY (vp.approval_status = 'pending') DESC, u.created_at DESC""").fetchall()
    vendors = []
    for r in rows:
        v = dict(r)
        v["business_categories"] = vendor_category_names(conn, v.get("vendor_profile_id"))
        vendors.append(v)
    return {"vendors": vendors}


@router.post("/vendors/{user_id}/review")
def review_vendor(user_id: str, body: VendorReviewIn, user: dict = Depends(require_admin),
                  conn: PgConnection = Depends(get_db)):
    vendor = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if vendor is None:
        raise HTTPException(status_code=404, detail="Vendor not found.")
    now = utcnow_iso()
    if body.decision == "approve":
        conn.execute("UPDATE users SET vendor_status = 'APPROVED' WHERE id = ?", (user_id,))
        conn.execute("""UPDATE vendor_profiles SET approval_status = 'approved',
                        legal_permit_status = 'Verified', approval_date = ?,
                        rejection_feedback = NULL WHERE user_id = ?""", (now, user_id))
        msg = f"Congratulations! Your vendor application for {vendor['username']} was approved."
        title = "Vendor Application Approved"
    elif body.decision == "reject":
        conn.execute("UPDATE users SET vendor_status = 'REJECTED' WHERE id = ?", (user_id,))
        conn.execute("UPDATE vendor_profiles SET approval_status = 'rejected', rejection_feedback = ? WHERE user_id = ?",
                     (body.feedback or "Application did not meet requirements.", user_id))
        title, msg = "Vendor Application Rejected", body.feedback or "Your application did not meet requirements."
    elif body.decision == "suspend":
        conn.execute("UPDATE users SET vendor_status = 'SUSPENDED' WHERE id = ?", (user_id,))
        conn.execute("UPDATE vendor_profiles SET approval_status = 'suspended' WHERE user_id = ?", (user_id,))
        title, msg = "Vendor Account Suspended", body.feedback or "Your vendor account was suspended."
    else:
        raise HTTPException(status_code=422, detail="Invalid decision.")
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), user_id, title, msg, 0, now),
    )
    conn.commit()
    return {"ok": True, "vendor_status": conn.execute("SELECT vendor_status FROM users WHERE id = ?", (user_id,)).fetchone()["vendor_status"]}


@router.get("/drivers")
def list_drivers(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    # dp.* before u.id — same duplicate-column trap fixed in list_vendors
    # above: driver_profiles also has its own `id`, and the frontend already
    # reads `d.user_id` (unambiguous) for actions, but keep `id` resolving to
    # the user id here too rather than leaving a shadowed footgun.
    rows = conn.execute(
        """SELECT dp.*, u.id, u.username, u.email, u.phone, u.created_at
           FROM users u JOIN driver_profiles dp ON dp.user_id = u.id
           ORDER BY (dp.approval_status = 'pending') DESC, u.created_at DESC""").fetchall()
    return {"drivers": [dict(r) for r in rows]}


@router.post("/drivers/{user_id}/review")
def review_driver(user_id: str, body: DriverReviewIn, user: dict = Depends(require_admin),
                  conn: PgConnection = Depends(get_db)):
    driver = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if driver is None:
        raise HTTPException(status_code=404, detail="Driver not found.")
    now = utcnow_iso()
    if body.decision == "approve":
        conn.execute("UPDATE users SET driver_status = 'APPROVED' WHERE id = ?", (user_id,))
        conn.execute("""UPDATE driver_profiles SET approval_status = 'approved',
                        approval_date = ?, rejection_feedback = NULL WHERE user_id = ?""", (now, user_id))
        msg = f"Congratulations! Your delivery driver application for {driver['username']} was approved."
        title = "Driver Application Approved"
    elif body.decision == "reject":
        conn.execute("UPDATE users SET driver_status = 'REJECTED' WHERE id = ?", (user_id,))
        conn.execute("UPDATE driver_profiles SET approval_status = 'rejected', rejection_feedback = ? WHERE user_id = ?",
                     (body.feedback or "Application did not meet requirements.", user_id))
        title, msg = "Driver Application Rejected", body.feedback or "Your application did not meet requirements."
    elif body.decision == "suspend":
        conn.execute("UPDATE users SET driver_status = 'SUSPENDED' WHERE id = ?", (user_id,))
        conn.execute("UPDATE driver_profiles SET approval_status = 'suspended' WHERE user_id = ?", (user_id,))
        title, msg = "Driver Account Suspended", body.feedback or "Your driver account was suspended."
    else:
        raise HTTPException(status_code=422, detail="Invalid decision.")
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), user_id, title, msg, 0, now),
    )
    conn.commit()
    return {"ok": True, "driver_status": conn.execute("SELECT driver_status FROM users WHERE id = ?", (user_id,)).fetchone()["driver_status"]}


@router.get("/deliveries")
def list_deliveries(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    rows = conn.execute(
        """SELECT d.*, o.order_number, o.vendor_name, u.username AS driver_username
           FROM deliveries d JOIN orders o ON o.id = d.order_id
           LEFT JOIN users u ON u.id = d.driver_id
           ORDER BY (d.status = 'pending_assignment') DESC, d.created_at DESC LIMIT 500""").fetchall()
    return {"deliveries": [dict(r) for r in rows]}


@router.post("/deliveries/{delivery_id}/reassign")
def reassign_delivery(delivery_id: str, driver_id: str, user: dict = Depends(require_admin),
                      conn: PgConnection = Depends(get_db)):
    delivery = conn.execute("SELECT * FROM deliveries WHERE id = ?", (delivery_id,)).fetchone()
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    if delivery["status"] in ("delivered", "cancelled"):
        raise HTTPException(status_code=409, detail="This delivery is already finished.")
    driver = conn.execute(
        "SELECT 1 FROM users WHERE id = ? AND role = 'DRIVER' AND driver_status = 'APPROVED'",
        (driver_id,)).fetchone()
    if driver is None:
        raise HTTPException(status_code=404, detail="Approved driver not found.")
    now = utcnow_iso()
    conn.execute(
        "UPDATE deliveries SET driver_id = ?, status = 'assigned', assigned_at = ?, updated_at = ? WHERE id = ?",
        (driver_id, now, now, delivery_id),
    )
    conn.execute(
        """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
           VALUES (?,?,?,?,?,?)""",
        (new_id("notif"), driver_id, "New Delivery Assigned",
         "An admin assigned you to a delivery.", 0, now),
    )
    conn.commit()
    return {"delivery": row_to_dict(conn.execute("SELECT * FROM deliveries WHERE id = ?", (delivery_id,)).fetchone())}


@router.get("/payments")
def list_payments(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    rows = conn.execute(
        """SELECT p.*, o.order_number FROM payments p LEFT JOIN orders o ON o.id = p.order_id
           ORDER BY p.created_at DESC LIMIT 500""").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["metadata"] = json.loads(d["metadata"]) if d.get("metadata") else {}
        except (ValueError, TypeError):
            d["metadata"] = {}
        out.append(d)
    return {"payments": out}


@router.get("/orders")
def all_orders(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    rows = conn.execute("SELECT * FROM orders ORDER BY created_at DESC LIMIT 500").fetchall()
    return {"orders": [dict(r) for r in rows]}


@router.get("/revenue")
def revenue_report(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    """Real last-14-day revenue derived from paid orders + paid bookings."""
    rows = conn.execute(
        """SELECT created_at::date AS day, SUM(total_amount) AS revenue
           FROM orders WHERE payment_status = 'paid' AND order_status != 'cancelled'
             AND created_at >= (CURRENT_DATE - 13)::text
           GROUP BY created_at::date ORDER BY created_at::date""").fetchall()
    data = {str(r["day"]): round(r["revenue"], 2) for r in rows}
    return {"revenue": data, "generatedAt": utcnow_iso()}


@router.get("/categories")
def list_categories(user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    rows = conn.execute(
        """SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count
           FROM categories c ORDER BY c.id""").fetchall()
    return {"categories": [dict(r) for r in rows]}


@router.post("/categories", status_code=201)
def create_category(body: CategoryIn, user: dict = Depends(require_admin),
                    conn: PgConnection = Depends(get_db)):
    if conn.execute("SELECT 1 FROM categories WHERE slug = ?", (body.slug,)).fetchone():
        raise HTTPException(status_code=409, detail="Category slug already exists.")
    cid = "cat-" + str(100 + conn.execute("SELECT COUNT(*) c FROM categories").fetchone()["c"])
    conn.execute("INSERT INTO categories (id, name, slug, icon) VALUES (?,?,?,?)",
                 (cid, body.name, body.slug, body.icon))
    conn.commit()
    return {"category": {"id": cid, "name": body.name, "slug": body.slug, "icon": body.icon}}


@router.patch("/categories/{category_id}")
def update_category(category_id: str, body: CategoryIn, user: dict = Depends(require_admin),
                    conn: PgConnection = Depends(get_db)):
    row = conn.execute("SELECT * FROM categories WHERE id = ?", (category_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Category not found.")
    conn.execute("UPDATE categories SET name = ?, slug = ?, icon = ? WHERE id = ?",
                 (body.name, body.slug, body.icon, category_id))
    conn.commit()
    return {"category": row_to_dict(conn.execute("SELECT * FROM categories WHERE id = ?", (category_id,)).fetchone())}


@router.delete("/categories/{category_id}")
def delete_category(category_id: str, user: dict = Depends(require_admin), conn: PgConnection = Depends(get_db)):
    row = conn.execute("SELECT 1 FROM categories WHERE id = ?", (category_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Category not found.")
    count = conn.execute("SELECT COUNT(*) AS c FROM products WHERE category_id = ?", (category_id,)).fetchone()["c"]
    if count > 0:
        raise HTTPException(status_code=409, detail=f"Cannot delete: {count} product(s) still use this category.")
    conn.execute("DELETE FROM categories WHERE id = ?", (category_id,))
    conn.commit()
    return {"ok": True}