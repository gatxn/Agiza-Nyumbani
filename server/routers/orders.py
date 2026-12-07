"""Orders: customer views own orders only (IDOR-safe), cancel flow."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from ..db import PgConnection, new_id, row_to_dict, utcnow_iso
from ..payment_flow import expire_stale_intents
from ..security import get_current_user, get_db

router = APIRouter(prefix="/api/orders", tags=["orders"])


def _order_detail(conn: PgConnection, order_id: str, viewer: dict,
                  allow_vendor: bool = False) -> dict:
    order = row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone())
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found.")
    if order["customer_id"] != viewer["id"]:
        if not (allow_vendor and (order["vendor_id"] == viewer["id"] or viewer["role"] == "ADMIN")):
            raise HTTPException(status_code=403, detail="You do not have access to this order.")
    order["items"] = [dict(r) for r in conn.execute(
        "SELECT * FROM order_items WHERE order_id = ?", (order_id,)).fetchall()]
    pay = conn.execute("SELECT * FROM payments WHERE order_id = ?", (order_id,)).fetchone()
    order["payment"] = dict(pay) if pay else None
    delivery = conn.execute(
        """SELECT d.*, u.first_name AS driver_first_name, u.last_name AS driver_last_name,
                  u.phone AS driver_phone
           FROM deliveries d LEFT JOIN users u ON u.id = d.driver_id
           WHERE d.order_id = ?""", (order_id,)).fetchone()
    order["delivery"] = dict(delivery) if delivery else None
    return order


@router.get("")
def my_orders(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    expire_stale_intents(conn)
    rows = conn.execute(
        "SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC", (user["id"],)
    ).fetchall()
    orders = []
    for r in rows:
        o = dict(r)
        o["items"] = [dict(x) for x in conn.execute(
            "SELECT * FROM order_items WHERE order_id = ?", (o["id"],)).fetchall()]
        delivery = conn.execute(
            """SELECT d.*, u.first_name AS driver_first_name, u.last_name AS driver_last_name
               FROM deliveries d LEFT JOIN users u ON u.id = d.driver_id
               WHERE d.order_id = ?""", (o["id"],)).fetchone()
        o["delivery"] = dict(delivery) if delivery else None
        orders.append(o)
    return {"orders": orders}


@router.get("/{order_id}")
def order_detail(order_id: str, user: dict = Depends(get_current_user),
                 conn: PgConnection = Depends(get_db)):
    return _order_detail(conn, order_id, user)


@router.post("/{order_id}/cancel")
def cancel_order(order_id: str, user: dict = Depends(get_current_user),
                 conn: PgConnection = Depends(get_db)):
    order = row_to_dict(conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone())
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found.")
    if order["customer_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="You can only cancel your own orders.")
    if order["order_status"] in ("delivered", "cancelled"):
        raise HTTPException(status_code=409, detail="This order cannot be cancelled.")
    if order["payment_status"] == "paid":
        raise HTTPException(status_code=409, detail="Paid orders cannot be cancelled from here. Contact support.")
    if order.get("payment_intent_id"):
        intent = conn.execute("SELECT status FROM payment_intents WHERE id = ?",
                              (order["payment_intent_id"],)).fetchone()
        if intent and intent["status"] == "pending":
            raise HTTPException(
                status_code=409,
                detail="Payment for this order is still in progress. Cancel it from the payment screen or wait for it to expire.")

    delivery = row_to_dict(conn.execute("SELECT * FROM deliveries WHERE order_id = ?", (order_id,)).fetchone())
    if delivery and delivery["status"] != "pending_assignment":
        raise HTTPException(status_code=409, detail="This order cannot be cancelled because delivery has already begun.")

    placed_at = datetime.fromisoformat(order["created_at"])
    if (datetime.now(timezone.utc) - placed_at).total_seconds() > 300:
        raise HTTPException(status_code=409, detail="Orders can only be cancelled within 5 minutes of placing them.")

    now = utcnow_iso()
    conn.execute("UPDATE orders SET order_status = 'cancelled', updated_at = ? WHERE id = ?",
                 (now, order_id))
    # Restore stock for cancelled order products.
    conn.execute(
        "UPDATE products SET stock_quantity = stock_quantity + "
        "(SELECT oi.quantity FROM order_items oi WHERE oi.order_id = ? AND oi.product_id = products.id) "
        "WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ?)",
        (order_id, order_id),
    )
    if delivery:
        conn.execute("UPDATE deliveries SET status = 'cancelled', updated_at = ? WHERE id = ?", (now, delivery["id"]))
        if delivery["driver_id"]:
            conn.execute(
                "INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?,?,?,?,?,?)",
                (new_id("notif"), delivery["driver_id"], "Delivery cancelled",
                 f"Order {order['order_number']} was cancelled by the customer and no longer needs delivery.",
                 False, now),
            )
    conn.commit()
    return {"ok": True}