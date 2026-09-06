"""Orders: customer views own orders only (IDOR-safe), cancel flow."""

from fastapi import APIRouter, Depends, HTTPException

from ..db import PgConnection, row_to_dict, utcnow_iso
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
    conn.commit()
    return {"ok": True}