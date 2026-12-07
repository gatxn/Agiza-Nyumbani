"""Delivery driver hub: registration, profile/location, dispatch pool,
status updates, and stats. Drivers are a fully separate account type
(role='DRIVER') from Customer/Vendor — see the delivery-platform plan.

Auto-assignment happens at checkout time (see checkout.py), using
db.find_nearest_available_driver. The /available + /claim endpoints here are
the fallback path for when no driver was online at that moment.
"""

import logging

import psycopg
from fastapi import APIRouter, Depends, HTTPException

from ..db import PgConnection, new_id, now_ms, row_to_dict, utcnow_iso
from ..email_service import EmailSendError, send_otp_email
from ..payment_flow import mark_cod_paid_if_due
from ..schemas import DeliveryStatusIn, DriverProfileIn, DriverRegisterIn
from ..security import (
    create_email_otp,
    driver_profile_for,
    get_current_user,
    get_db,
    hash_password,
    require_approved_driver,
)

router = APIRouter(prefix="/api/delivery", tags=["delivery"])
logger = logging.getLogger("agiza_nyumbani.delivery")


@router.post("/register", status_code=201)
def register_driver(body: DriverRegisterIn, conn: PgConnection = Depends(get_db)):
    email = body.email.lower().strip()
    if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    if conn.execute("SELECT 1 FROM users WHERE username = ?", (body.username,)).fetchone():
        raise HTTPException(status_code=409, detail="That username is already taken.")

    salt, pwd_hash = hash_password(body.password)
    user_id = new_id("usr")
    now = utcnow_iso()
    try:
        conn.execute(
            """INSERT INTO users (id, username, email, role, password_salt, password_hash,
               auth_provider, profile_image, first_name, last_name, phone, current_mode,
               driver_status, is_verified, is_active, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (user_id, body.username, email, "DRIVER", salt, pwd_hash, "LOCAL",
             "", body.first_name, body.last_name, body.phone, "CUSTOMER",
             "PENDING", 0, 1, now, now),
        )
    except psycopg.errors.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Could not create account. Please try again.") from exc

    conn.execute(
        """INSERT INTO driver_profiles (id, user_id, vehicle_type, license_plate,
           license_number, id_document, approval_status)
           VALUES (?,?,?,?,?,?,'pending')""",
        (new_id("drv"), user_id, body.vehicle_type, body.license_plate,
         body.license_number, body.id_document),
    )

    # No session yet — same email-OTP-first flow as customer registration
    # (server/routers/auth.py). /api/auth/verify-otp works unchanged here:
    # it looks up the user by email regardless of role.
    code = create_email_otp(conn, user_id)
    try:
        send_otp_email(email, body.first_name, code)
    except EmailSendError as exc:
        logger.warning("Driver register: failed to send OTP email to %s: %s", email, exc)

    return {"pending_verification": True, "email": email}


@router.get("/application")
def application(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    if user["role"] != "DRIVER":
        raise HTTPException(status_code=403, detail="Not a driver account.")
    profile = driver_profile_for(conn, user["id"])
    return {"driver_status": user["driver_status"], "profile": profile}


@router.get("/profile")
def get_profile(user: dict = Depends(require_approved_driver), conn: PgConnection = Depends(get_db)):
    return {"profile": driver_profile_for(conn, user["id"])}


@router.patch("/profile")
def update_profile(body: DriverProfileIn, user: dict = Depends(require_approved_driver),
                   conn: PgConnection = Depends(get_db)):
    fields = ["vehicle_type", "license_plate", "license_number", "bank_name",
              "bank_routing", "bank_account"]
    updates = {k: v for k in fields if (v := getattr(body, k)) is not None}
    if body.is_online is not None:
        updates["is_online"] = 1 if body.is_online else 0
    if body.current_lat is not None and body.current_lng is not None:
        updates["current_lat"] = body.current_lat
        updates["current_lng"] = body.current_lng
        updates["last_location_update"] = now_ms()

    if updates:
        sets = ", ".join(f"{k} = ?" for k in updates)
        conn.execute(f"UPDATE driver_profiles SET {sets} WHERE user_id = ?",
                     (*updates.values(), user["id"]))
        conn.commit()

    return {"profile": driver_profile_for(conn, user["id"])}


@router.get("/available")
def available_deliveries(user: dict = Depends(require_approved_driver), conn: PgConnection = Depends(get_db)):
    """Fallback self-claim pool — deliveries still unassigned (no driver was
    online/nearby at checkout time)."""
    rows = conn.execute(
        """SELECT d.*, o.order_number, o.shipping_recipient, o.shipping_street,
                  o.shipping_city, o.shipping_state
           FROM deliveries d JOIN orders o ON o.id = d.order_id
           WHERE d.status = 'pending_assignment'
           ORDER BY d.created_at ASC LIMIT 50"""
    ).fetchall()
    return {"deliveries": [dict(r) for r in rows]}


@router.post("/{delivery_id}/claim")
def claim_delivery(delivery_id: str, user: dict = Depends(require_approved_driver),
                   conn: PgConnection = Depends(get_db)):
    delivery = row_to_dict(conn.execute("SELECT * FROM deliveries WHERE id = ?", (delivery_id,)).fetchone())
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    if delivery["status"] != "pending_assignment":
        raise HTTPException(status_code=409, detail="This delivery has already been assigned.")

    active = conn.execute(
        "SELECT 1 FROM deliveries WHERE driver_id = ? AND status IN ('assigned','picked_up','in_transit')",
        (user["id"],),
    ).fetchone()
    if active:
        raise HTTPException(status_code=409, detail="Finish your current delivery before claiming another.")

    now = utcnow_iso()
    conn.execute(
        "UPDATE deliveries SET driver_id = ?, status = 'assigned', assigned_at = ?, updated_at = ? WHERE id = ?",
        (user["id"], now, now, delivery_id),
    )
    conn.commit()
    return {"delivery": row_to_dict(conn.execute("SELECT * FROM deliveries WHERE id = ?", (delivery_id,)).fetchone())}


@router.patch("/{delivery_id}/status")
def update_delivery_status(delivery_id: str, body: DeliveryStatusIn,
                           user: dict = Depends(require_approved_driver),
                           conn: PgConnection = Depends(get_db)):
    delivery = row_to_dict(conn.execute(
        "SELECT * FROM deliveries WHERE id = ? AND driver_id = ?", (delivery_id, user["id"])).fetchone())
    if delivery is None:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    if delivery["status"] in ("delivered", "failed", "cancelled"):
        raise HTTPException(status_code=409, detail="This delivery is already finished.")

    now = utcnow_iso()
    updates = {"status": body.status, "updated_at": now}
    if body.status == "picked_up":
        updates["picked_up_at"] = now
    elif body.status == "delivered":
        updates["delivered_at"] = now
    elif body.status == "failed":
        updates["failure_reason"] = body.failure_reason or "Delivery failed."

    sets = ", ".join(f"{k} = ?" for k in updates)
    conn.execute(f"UPDATE deliveries SET {sets} WHERE id = ?", (*updates.values(), delivery_id))

    if body.status == "delivered":
        conn.execute(
            "UPDATE driver_profiles SET total_deliveries = total_deliveries + 1 WHERE user_id = ?",
            (user["id"],),
        )
        mark_cod_paid_if_due(conn, delivery["order_id"], now)

    order = row_to_dict(conn.execute("SELECT customer_id, order_number FROM orders WHERE id = ?",
                                      (delivery["order_id"],)).fetchone())
    if order:
        titles = {
            "picked_up": "Order Picked Up",
            "in_transit": "Order On The Way",
            "delivered": "Order Delivered",
            "failed": "Delivery Issue",
        }
        conn.execute(
            """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
               VALUES (?,?,?,?,?,?)""",
            (new_id("notif"), order["customer_id"], titles.get(body.status, "Delivery Update"),
             f"Your order {order['order_number']} is now {body.status.replace('_', ' ')}.", 0, now),
        )
    conn.commit()
    return {"delivery": row_to_dict(conn.execute("SELECT * FROM deliveries WHERE id = ?", (delivery_id,)).fetchone())}


@router.get("/history")
def delivery_history(user: dict = Depends(require_approved_driver), conn: PgConnection = Depends(get_db)):
    rows = conn.execute(
        """SELECT d.*, o.order_number FROM deliveries d JOIN orders o ON o.id = d.order_id
           WHERE d.driver_id = ? ORDER BY d.created_at DESC""",
        (user["id"],),
    ).fetchall()
    return {"deliveries": [dict(r) for r in rows]}


@router.get("/stats")
def driver_stats(user: dict = Depends(require_approved_driver), conn: PgConnection = Depends(get_db)):
    profile = driver_profile_for(conn, user["id"]) or {}
    active = conn.execute(
        "SELECT COUNT(*) c FROM deliveries WHERE driver_id = ? AND status IN ('assigned','picked_up','in_transit')",
        (user["id"],),
    ).fetchone()["c"]
    pending_pool = conn.execute("SELECT COUNT(*) c FROM deliveries WHERE status = 'pending_assignment'").fetchone()["c"]
    earnings = conn.execute(
        """SELECT COALESCE(SUM(d.delivery_fee * (1 - dp.commission_rate)), 0) s
           FROM deliveries d JOIN driver_profiles dp ON dp.user_id = d.driver_id
           WHERE d.driver_id = ? AND d.status = 'delivered'""",
        (user["id"],),
    ).fetchone()["s"]
    return {
        "totalDeliveries": profile.get("total_deliveries", 0),
        "activeDeliveries": active,
        "availablePool": pending_pool,
        "earnings": round(earnings, 2),
        "rating": profile.get("rating", 5.0),
        "isOnline": bool(profile.get("is_online")),
        "generatedAt": utcnow_iso(),
    }
