"""Server-side shopping cart. Totals are always computed server-side."""

import json

from fastapi import APIRouter, Depends, HTTPException

from ..db import PgConnection, discounted_price
from ..schemas import CartAddIn, CartUpdateIn
from ..security import get_current_user, get_db

router = APIRouter(prefix="/api/cart", tags=["cart"])


def cart_items(conn: PgConnection, user_id: str, approved_only: bool = True) -> list[dict]:
    sql = """SELECT ci.product_id AS product_id, ci.quantity, p.name, p.price, p.discount_pct,
                    p.type, p.stock_quantity, p.images, p.vendor_id, p.vendor_name,
                    p.category_name, p.status
             FROM cart_items ci JOIN products p ON p.id = ci.product_id
             WHERE ci.user_id = ?"""
    rows = conn.execute(sql, (user_id,)).fetchall()
    items = []
    for r in rows:
        item = dict(r)
        if item.get("status") != "active":
            continue
        if approved_only:
            vendor = conn.execute(
                "SELECT vendor_status FROM users WHERE id = ?", (item["vendor_id"],)).fetchone()
            if not vendor or vendor["vendor_status"] != "APPROVED":
                continue
        try:
            item["images"] = json.loads(item["images"] or "[]")
        except (ValueError, TypeError):
            item["images"] = []
        # `price` stays the vendor's listed price (for strikethrough display);
        # the vendor-set listing discount (not a customer-typed promo code)
        # is what actually gets charged.
        item["unit_price"] = discounted_price(item["price"], item.get("discount_pct"))
        item["line_total"] = round(item["unit_price"] * item["quantity"], 2)
        items.append(item)
    return items


def cart_summary(conn: PgConnection, user_id: str) -> dict:
    items = cart_items(conn, user_id)
    subtotal = round(sum(i["line_total"] for i in items), 2)
    return {"items": items, "count": len(items), "subtotal": subtotal}


@router.get("")
def get_cart(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    return cart_summary(conn, user["id"])


@router.post("/items", status_code=201)
def add_item(body: CartAddIn, user: dict = Depends(get_current_user),
             conn: PgConnection = Depends(get_db)):
    product = conn.execute("SELECT * FROM products WHERE id = ?", (body.product_id,)).fetchone()
    if product is None or product["status"] != "active":
        raise HTTPException(status_code=404, detail="Product not found or unavailable.")
    vendor = conn.execute("SELECT vendor_status, is_active FROM users WHERE id = ?",
                          (product["vendor_id"],)).fetchone()
    if not vendor or vendor["vendor_status"] != "APPROVED" or not vendor["is_active"]:
        raise HTTPException(status_code=403, detail="This product's vendor is not approved.")

    qty = body.quantity
    if product["type"] == "product" and qty > product["stock_quantity"]:
        raise HTTPException(status_code=409, detail="Only {stock} in stock.".format(stock=product["stock_quantity"]))

    existing = conn.execute("SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?",
                            (user["id"], body.product_id)).fetchone()
    if existing:
        new_qty = existing["quantity"] + qty
        if product["type"] == "product" and new_qty > product["stock_quantity"]:
            raise HTTPException(status_code=409, detail="Only {stock} in stock.".format(stock=product["stock_quantity"]))
        conn.execute("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND product_id = ?",
                     (new_qty, user["id"], body.product_id))
    else:
        conn.execute("INSERT INTO cart_items (user_id, product_id, quantity) VALUES (?,?,?)",
                     (user["id"], body.product_id, qty))
    conn.commit()
    return cart_summary(conn, user["id"])


@router.patch("/items/{product_id}")
def update_item(product_id: str, body: CartUpdateIn, user: dict = Depends(get_current_user),
                conn: PgConnection = Depends(get_db)):
    product = conn.execute("SELECT type, stock_quantity FROM products WHERE id = ?", (product_id,)).fetchone()
    if body.quantity == 0:
        conn.execute("DELETE FROM cart_items WHERE user_id = ? AND product_id = ?", (user["id"], product_id))
    else:
        if product and product["type"] == "product" and body.quantity > product["stock_quantity"]:
            raise HTTPException(status_code=409, detail="Only {stock} in stock.".format(stock=product["stock_quantity"]))
        conn.execute("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND product_id = ?",
                     (body.quantity, user["id"], product_id))
    conn.commit()
    return cart_summary(conn, user["id"])


@router.delete("/items/{product_id}")
def remove_item(product_id: str, user: dict = Depends(get_current_user),
                conn: PgConnection = Depends(get_db)):
    conn.execute("DELETE FROM cart_items WHERE user_id = ? AND product_id = ?", (user["id"], product_id))
    conn.commit()
    return cart_summary(conn, user["id"])


@router.delete("")
def clear_cart(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    conn.execute("DELETE FROM cart_items WHERE user_id = ?", (user["id"],))
    conn.commit()
    return cart_summary(conn, user["id"])