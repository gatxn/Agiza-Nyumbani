"""End-to-end integration test for the FastAPI backend.

Runs against a real PostgreSQL database via FastAPI TestClient — its schema is
dropped and rebuilt fresh on every run, so point this at a disposable/test
database, never production. This script is the Phase 17 test harness
(pytest-compatible naming; plain-python runner today).

Run: TEST_DATABASE_URL=postgresql://... python tests/test_integration.py
"""

import os
import sys
import traceback

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

RESULTS = []


def check(name, cond, extra=""):
    status = "PASS" if cond else "FAIL"
    RESULTS.append((status, name, extra))
    print(f"[{status}] {name} {extra}")
    return cond


def run_tests():
    # --- fresh DB -----------------------------------------------------------
    test_db_url = os.environ.get("TEST_DATABASE_URL", "")
    if not test_db_url:
        print("TEST_DATABASE_URL is not set — point it at a disposable Postgres "
              "database (never production; its schema gets dropped and rebuilt).")
        return 1
    os.environ["DATABASE_URL"] = test_db_url

    from server.main import app
    from server.db import backfill_vendor_categories, connect, init_db, seed

    conn = connect()
    conn.execute("DROP SCHEMA public CASCADE")
    conn.execute("CREATE SCHEMA public")
    conn.commit()
    init_db(conn)
    seed(conn)
    backfill_vendor_categories(conn)
    conn.close()

    from fastapi.testclient import TestClient
    client = TestClient(app)
    J = client  # alias

    # --- bootstrap (anonymous) ----------------------------------------------
    r = J.get("/api/bootstrap")
    check("bootstrap anon 200", r.status_code == 200, f"status={r.status_code}")
    data = r.json()
    check("bootstrap has config", "config" in data and data["config"]["currency"] == "TZS")
    anon_products = data["products"]
    check("anon sees approved-vendor products only",
          all(p["vendor_id"] == "usr-2" for p in anon_products),
          f"vendors={sorted({p['vendor_id'] for p in anon_products})}")

    # --- register new user ---------------------------------------------------
    r = J.post("/api/auth/register", json={
        "first_name": "Test", "last_name": "User", "username": "testuser",
        "email": "test@example.com", "password": "TestPass123!", "phone": "+255 700 000 000",
    })
    check("register 201", r.status_code == 201, f"status={r.status_code} detail={r.text}")
    check("register cookie set", J.cookies.get("agiza_session") is not None)

    # duplicate register blocked
    r2 = J.post("/api/auth/register", json={
        "first_name": "Test", "last_name": "User", "username": "testuser2",
        "email": "test@example.com", "password": "TestPass123!",
    })
    check("duplicate email rejected", r2.status_code == 409)

    # --- login as Elena (customer) -------------------------------------------
    r = J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})
    check("login elena", r.status_code == 200, f"status={r.status_code} {r.text}")
    check("login wrong password", J.post("/api/auth/login", json={
        "email_or_username": "elena@example.com", "password": "wrong"}).status_code == 401)

    # --- catalog gating (Zenith pending => not visible) -----------------------
    cat = J.get("/api/catalog").json()
    ids = {p["id"] for p in cat["products"]}
    check("zenith products hidden while pending", "prod-3" not in ids and "prod-6" not in ids,
          f"visible={sorted(ids)}")

    # --- cart + checkout (server totals, stock decrement) ---------------------
    r = J.post("/api/cart/items", json={"product_id": "prod-1", "quantity": 2})
    check("add to cart", r.status_code == 201, r.text)
    check("cart subtotal = 2*649974", abs(r.json()["subtotal"] - 1299948) < 1, str(r.json().get("subtotal")))

    r = J.get("/api/checkout/summary")
    check("checkout summary 200", r.status_code == 200, r.text)
    totals = r.json()["totals"]
    # subtotal > threshold => free shipping; tax 5%; total matches
    expected_total = round(1299948 * 1.05, 2)
    check("checkout totals consistent (display==charge)", abs(totals["total_amount"] - expected_total) < 1,
          f"subtotal={totals['subtotal']} tax={totals['tax_amount']} ship={totals['shipping_fee']} total={totals['total_amount']}")

    before_stock = None
    _r = J.get("/api/catalog/products/prod-1")
    before_stock = _r.json()["product"]["stock_quantity"]

    r = J.post("/api/checkout", json={
        "shipping_recipient": "Elena Vance",
        "shipping_street": "742 Evergreen Terrace",
        "shipping_city": "Springfield",
        "shipping_state": "OR",
        "shipping_postal": "97477",
        "shipping_phone": "+255 712 345 678",
        "payment_method": "card",
    })
    check("checkout 201", r.status_code == 201, f"status={r.status_code} {r.text}")
    ores = r.json()
    check("checkout returns order with payment", len(ores["orders"]) == 1 and ores["orders"][0]["payment"]["status"] == "paid",
          str(ores))
    check("sandbox flagged", ores["sandboxMode"] is True)

    after_stock = J.get("/api/catalog/products/prod-1").json()["product"]["stock_quantity"]
    check("stock decremented by 2", before_stock - after_stock == 2, f"{before_stock}->{after_stock}")
    check("cart cleared after checkout", J.get("/api/cart").json()["count"] == 0)

    # --- vendor notification created ------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "contact@apextech.com", "password": "Apex@Agiza2026"})
    notifs = J.get("/api/notifications").json()["notifications"]
    check("vendor got order notification", any("New Order Received" in n["title"] for n in notifs),
          str([n["title"] for n in notifs]))

    # --- vendor data isolation -------------------------------------------------
    prods = J.get("/api/vendor/products").json()["products"]
    check("vendor sees own products only", all(p["vendor_id"] == "usr-2" for p in prods),
          f"vendors={sorted({p['vendor_id'] for p in prods})}")
    # try to read another vendor's product via admin-ish routes -> blocked
    r = J.patch("/api/vendor/bookings/bk-89422", json={"status": "confirmed"})
    check("vendor cannot touch other vendor's booking", r.status_code == 404, f"status={r.status_code}")

    # --- bookings lifecycle -----------------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})
    r = J.post("/api/bookings", json={
        "product_id": "prod-2", "booking_date": "2026-08-25", "time_slot": "09:00 AM",
        "customer_phone": "+255 712 345 678", "special_requirements": "test",
    })
    check("create booking", r.status_code == 201, r.text)
    bk_id = r.json()["booking"]["id"]
    check("booking starts pending (no auto-confirm)", r.json()["booking"]["status"] == "pending")

    J.post("/api/auth/login", json={"email_or_username": "contact@apextech.com", "password": "Apex@Agiza2026"})
    r = J.patch(f"/api/vendor/bookings/{bk_id}", json={"status": "confirmed"})
    check("vendor confirms booking", r.status_code == 200 and r.json()["booking"]["status"] == "confirmed", r.text)
    # reschedule is real
    r = J.post(f"/api/vendor/bookings/{bk_id}/reschedule", params={"new_date": "2026-08-26", "new_slot": "11:00 AM"})
    check("real reschedule updates date", r.status_code == 200 and r.json()["booking"]["booking_date"] == "2026-08-26",
          r.text)

    # --- vendor cannot add to cart (not relevant) but admin can approve ----------
    J.post("/api/auth/login", json={"email_or_username": "Admin/Gatxn", "password": "Admin@123"})
    r = J.get("/api/admin/dashboard")
    check("admin dashboard real numbers", r.status_code == 200 and r.json()["users"] >= 5, r.text)
    r = J.post("/api/admin/vendors/usr-3/review", json={"decision": "approve", "feedback": "Approved"})
    check("admin approves zenith", r.status_code == 200 and r.json()["vendor_status"] == "APPROVED", r.text)

    J.post("/api/auth/login", json={"email_or_username": "hello@zenithwellness.com", "password": "Zenith@Agiza2026"})
    cat = J.get("/api/catalog").json()
    ids = {p["id"] for p in cat["products"]}
    check("zenith products appear after approval", "prod-3" in ids and "prod-6" in ids, str(sorted(ids)))

    # --- non-admin cannot hit admin API ------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})
    r = J.get("/api/admin/dashboard")
    check("customer blocked from admin API", r.status_code == 403, f"status={r.status_code}")

    # --- dotfile protection -------------------------------------------------------
    r = J.get("/.env")
    check(".env not servable", r.status_code == 404, f"status={r.status_code}")
    r = J.get("/api/../.env")
    check("path traversal blocked", r.status_code in (404, 403), f"status={r.status_code}")

    # --- logout ---------------------------------------------------------------------
    r = J.post("/api/auth/logout")
    check("logout", r.status_code == 200)
    check("me returns 401 after logout", J.get("/api/auth/me").status_code == 401)

    # --------------------------------------------------------------------------------
    failed = [x for x in RESULTS if x[0] == "FAIL"]
    print("\n=====================")
    print(f"TOTAL: {len(RESULTS)}  PASS: {len(RESULTS)-len(failed)}  FAIL: {len(failed)}")
    for f in failed:
        print("  FAIL:", f[1], f[2])
    return 1 if failed else 0


if __name__ == "__main__":
    report_path = os.environ.get("REPORT_PATH", "")
    try:
        code = run_tests()
    except Exception:
        traceback.print_exc()
        code = 1
    if report_path:
        lines = [f"[{s}] {n} {e}" for s, n, e in RESULTS]
        failed = [x for x in RESULTS if x[0] == "FAIL"]
        lines.append(f"TOTAL={len(RESULTS)} PASS={len(RESULTS)-len(failed)} FAIL={len(failed)}")
        with open(report_path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines))
    sys.exit(code)
