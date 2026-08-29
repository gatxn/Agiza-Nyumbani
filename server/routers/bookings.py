"""Bookings: customer creates/cancels; vendor confirms/declines (in vendor router).

Booking state machine is server-enforced: a customer booking starts `pending`;
only the vendor can move it to `confirmed` or `declined`; the customer can
cancel their own pending/confirmed booking. No auto-confirmation anywhere.
"""

from fastapi import APIRouter, Depends, HTTPException

from ..db import PgConnection, new_id, row_to_dict, utcnow_iso
from ..schemas import BookingIn
from ..security import get_current_user, get_db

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
    if booking["status"] == "cancelled":
        raise HTTPException(status_code=409, detail="This booking is already cancelled.")
    conn.execute("UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?",
                 (utcnow_iso(), booking_id))
    conn.commit()
    return {"ok": True}