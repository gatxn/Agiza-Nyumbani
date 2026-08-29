"""Single bootstrap endpoint: session + catalog + config + notification count
in one round trip. Keeps the SPA's initial load fast and consistent."""

from fastapi import APIRouter, Depends, Request

from ..security import COOKIE_NAME, get_db, get_session_user, public_user_payload, vendor_profile_for
from .cart import cart_summary
from .catalog import _approved_vendors, _product_dict
from .config_router import public_config
from ..db import vendor_category_ids, vendor_category_names

router = APIRouter(prefix="/api", tags=["bootstrap"])


def _vendor_public_listing(conn, user_id: str) -> dict | None:
    u = conn.execute(
        "SELECT id, username FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    if u is None:
        return None
    vp = conn.execute(
        """SELECT id, business_name, business_category, business_address, business_description,
           rating, reviews_count, legal_permit_status FROM vendor_profiles WHERE user_id = ?""",
        (user_id,),
    ).fetchone()
    if vp is None:
        return None
    return {
        "id": u["id"],
        "username": u["username"],
        "vendor_profile": {
            "business_name": vp["business_name"],
            "business_category": vp["business_category"],
            "business_categories": vendor_category_names(conn, vp["id"]),
            "business_address": vp["business_address"],
            "business_description": vp["business_description"],
            "rating": vp["rating"],
            "reviews_count": vp["reviews_count"],
            "legal_permit_status": vp["legal_permit_status"],
        },
    }


@router.get("/bootstrap")
def bootstrap(request: Request, conn=Depends(get_db)):
    token = request.cookies.get(COOKIE_NAME)
    user = get_session_user(conn, token)

    categories = [dict(r) for r in conn.execute("SELECT * FROM categories ORDER BY id").fetchall()]

    vendor_ids = _approved_vendors(conn)
    vendors = [v for v in (_vendor_public_listing(conn, vid) for vid in vendor_ids) if v]
    placeholders = ",".join("?" for _ in vendor_ids) if vendor_ids else "''"
    params = list(vendor_ids)
    extra = ""
    if user:
        params.append(user["id"])
        extra = " OR p.vendor_id = ?"
    rows = conn.execute(
        f"""SELECT p.* FROM products p
            WHERE (p.vendor_id IN ({placeholders}){extra}) AND p.status = 'active'
            ORDER BY p.is_featured DESC, p.created_at DESC""",
        params,
    ).fetchall()
    products = [_product_dict(r, user) for r in rows]

    payload = {
        "config": public_config(),
        "categories": categories,
        "vendors": vendors,
        "products": products,
        "user": public_user_payload(user, conn) if user else None,
        "cart": cart_summary(conn, user["id"]) if user else {"items": [], "count": 0, "subtotal": 0},
        "unreadNotifications": 0,
    }
    if user:
        payload["unreadNotifications"] = conn.execute(
            "SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND is_read = 0", (user["id"],)
        ).fetchone()["c"]
    return payload