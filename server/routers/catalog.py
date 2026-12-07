"""Catalog: categories, product listings, product detail, search, reviews.

Products are only listed when their vendor is APPROVED (or the viewer is the
vendor themselves). This enforces the vendor-approval business rule and stops
the old data leak where a PENDING vendor's items appeared in the storefront.
"""

import json

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..db import PgConnection, discounted_price, new_id, row_to_dict, utcnow_iso, vendor_category_names
from ..schemas import ReviewIn
from ..security import get_current_user, get_db, rate_limited

router = APIRouter(prefix="/api", tags=["catalog"])


def _approved_vendors(conn: PgConnection) -> tuple:
    rows = conn.execute(
        "SELECT id FROM users WHERE vendor_status = 'APPROVED' AND is_active = 1"
    ).fetchall()
    return tuple(r["id"] for r in rows)


def _product_dict(row, viewer: dict | None = None) -> dict:
    p = dict(row)
    try:
        p["images"] = json.loads(p["images"] or "[]")
    except (ValueError, TypeError):
        p["images"] = []
    try:
        p["specs"] = json.loads(p["specs"]) if p["specs"] else {}
    except (ValueError, TypeError):
        p["specs"] = {}
    try:
        p["availability_days"] = json.loads(p["availability_days"]) if p["availability_days"] else []
    except (ValueError, TypeError):
        p["availability_days"] = []
    try:
        p["availability_slots"] = json.loads(p["availability_slots"]) if p["availability_slots"] else []
    except (ValueError, TypeError):
        p["availability_slots"] = []
    p["discounted_price"] = discounted_price(p["price"], p.get("discount_pct"))
    return p


@router.get("/catalog",
            dependencies=[Depends(rate_limited("catalog_browse", settings.rate_limit_catalog_per_minute))])
def catalog(viewer: dict | None = Depends(get_current_user),
            conn: PgConnection = Depends(get_db)):
    """Categories + public products (approved vendors only)."""
    categories = [dict(r) for r in conn.execute("SELECT * FROM categories ORDER BY id").fetchall()]

    vendor_ids = _approved_vendors(conn)
    placeholders = ",".join("?" for _ in vendor_ids) if vendor_ids else "''"
    params = list(vendor_ids)
    # Vendor sees their own products even while pending/rejected.
    extra = ""
    if viewer:
        params.append(viewer["id"])
        extra = f" OR p.vendor_id = ?"
    rows = conn.execute(
        f"""SELECT p.* FROM products p
            WHERE (p.vendor_id IN ({placeholders}){extra}) AND p.status = 'active'
            ORDER BY p.is_featured DESC, p.created_at DESC""",
        params,
    ).fetchall()
    products = [_product_dict(r, viewer) for r in rows]
    return {"categories": categories, "products": products}


@router.get("/categories")
def categories(conn: PgConnection = Depends(get_db)):
    return {"categories": [dict(r) for r in conn.execute("SELECT * FROM categories ORDER BY id").fetchall()]}


@router.get("/catalog/products/{product_id}")
def product_detail(product_id: str, viewer: dict | None = Depends(get_current_user),
                   conn: PgConnection = Depends(get_db)):
    row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Product not found.")
    vendor_ids = _approved_vendors(conn)
    if row["vendor_id"] not in vendor_ids and not (viewer and viewer["id"] == row["vendor_id"]):
        raise HTTPException(status_code=404, detail="Product not found.")
    product = _product_dict(row, viewer)

    vendor = row_to_dict(conn.execute(
        "SELECT u.id, u.first_name, u.last_name, u.vendor_status, vp.business_name, "
        "vp.business_description, vp.rating, vp.reviews_count, vp.business_address, "
        "vp.business_category, vp.id AS vp_id, vp.hours_mon_fri, vp.hours_sat, vp.hours_sun "
        "FROM users u LEFT JOIN vendor_profiles vp ON vp.user_id = u.id WHERE u.id = ?",
        (row["vendor_id"],),
    ).fetchone())
    if vendor:
        vendor["business_categories"] = vendor_category_names(conn, vendor.get("vp_id"))

    reviews = [dict(r) for r in conn.execute(
        "SELECT id, customer_name, rating, comment, verified, created_at "
        "FROM reviews WHERE product_id = ? ORDER BY created_at DESC LIMIT 50", (product_id,)
    ).fetchall()]

    similar = []
    if row["category_id"]:
        similar = [_product_dict(r, viewer) for r in conn.execute(
            "SELECT * FROM products WHERE category_id = ? AND id != ? AND status = 'active' "
            "ORDER BY rating DESC LIMIT 4", (row["category_id"], product_id)
        ).fetchall()]

    return {"product": product, "vendor": vendor, "reviews": reviews, "similar": similar}


@router.get("/catalog/search",
            dependencies=[Depends(rate_limited("catalog_browse", settings.rate_limit_catalog_per_minute))])
def search(q: str = "", category: str = "", type: str = "",
           viewer: dict | None = Depends(get_current_user),
           conn: PgConnection = Depends(get_db)):
    vendor_ids = _approved_vendors(conn)
    placeholders = ",".join("?" for _ in vendor_ids) if vendor_ids else "''"
    params: list = list(vendor_ids)

    sql = f"""SELECT p.* FROM products p
              WHERE p.vendor_id IN ({placeholders}) AND p.status = 'active'"""
    if q:
        sql += " AND (LOWER(p.name) LIKE ? OR LOWER(p.description) LIKE ? OR LOWER(p.category_name) LIKE ?)"
        like = f"%{q.lower()}%"
        params += [like, like, like]
    if category and category != "all":
        sql += " AND p.category_name = ?"
        params.append(category)
    if type in ("product", "service"):
        sql += " AND p.type = ?"
        params.append(type)
    sql += " ORDER BY p.is_featured DESC, p.rating DESC"
    rows = conn.execute(sql, params).fetchall()
    return {"products": [_product_dict(r, viewer) for r in rows]}


@router.post("/catalog/products/{product_id}/reviews", status_code=201,
             dependencies=[Depends(rate_limited("review", settings.rate_limit_review_per_minute))])
def add_review(product_id: str, body: ReviewIn, user: dict = Depends(get_current_user),
               conn: PgConnection = Depends(get_db)):
    row = conn.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Product not found.")
    if user["id"] == row["vendor_id"]:
        raise HTTPException(status_code=403, detail="You cannot review your own product.")

    existing = conn.execute("SELECT 1 FROM reviews WHERE product_id = ? AND customer_id = ?",
                            (product_id, user["id"])).fetchone()
    if existing:
        raise HTTPException(status_code=409, detail="You already reviewed this product.")

    # "Verified buyer" only when this customer actually paid for this product.
    verified = conn.execute(
        """SELECT 1 FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           WHERE oi.product_id = ? AND o.customer_id = ? AND o.payment_status = 'paid'
             AND o.order_status != 'cancelled' LIMIT 1""",
        (product_id, user["id"]),
    ).fetchone() is not None

    name = (user.get("first_name") or "") + " " + (user.get("last_name") or "")
    now = utcnow_iso()
    rid = new_id("rev")
    conn.execute(
        "INSERT INTO reviews (id, product_id, vendor_id, customer_id, customer_name, "
        "rating, comment, verified, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        (rid, product_id, row["vendor_id"], user["id"], name.strip(), body.rating,
         body.comment, 1 if verified else 0, now),
    )
    conn.execute("UPDATE products SET reviews_count = reviews_count + 1 WHERE id = ?", (product_id,))
    if row["vendor_id"]:
        conn.execute("UPDATE products SET rating = (SELECT ROUND(AVG(rating)::numeric,1) FROM reviews WHERE product_id = ?) WHERE id = ?",
                     (product_id, product_id))
        conn.execute("UPDATE vendor_profiles SET reviews_count = reviews_count + 1 WHERE user_id = ?", (row["vendor_id"],))
    conn.commit()
    return {"ok": True, "verified": verified}