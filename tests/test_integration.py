"""End-to-end integration test of the marketplace through its public HTTP API.

Drives the app the way the browser does, so every layer is exercised
together: FastAPI routing and Pydantic validation, the original routers and
security core, PgConnection over psycopg / psycopg-pool against a real
PostgreSQL server, and the email adapter (the Resend call is replaced by a
capture, so the emailed verification code can be read back).

SAFETY: this never touches the application's real tables. Like
tests/test_azampay_flow.py it creates a private Postgres schema (``it_test``),
points every connection at it, builds a fresh copy of the schema and seed data
there, runs the tests and finally drops only that schema. It needs
DATABASE_URL (from .env) but no separate database.

Run: python tests/test_integration.py
     REPORT_PATH=results.txt python tests/test_integration.py   (also saves the results)
"""

import datetime as dt
import os
import sys
import traceback

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ["RATE_LIMIT_CHECKOUT_PER_MIN"] = "1000"   # read at import time

import psycopg  # noqa: E402

from server.config import settings  # noqa: E402

SCHEMA = "it_test"
assert SCHEMA == "it_test"

RESULTS = []


def check(name, cond, extra=""):
    status = "PASS" if cond else "FAIL"
    RESULTS.append((status, name, extra))
    print(f"[{status}] {name} {extra}".rstrip())
    return cond


def admin_conn():
    return psycopg.connect(settings.database_url, autocommit=True)


def run_tests():
    if not settings.database_url:
        print("DATABASE_URL is not set (see .env.example).")
        return 2
    with admin_conn() as c:
        c.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        c.execute(f"CREATE SCHEMA {SCHEMA}")
    try:
        _run_in_schema()
    finally:
        from server import db
        if db._pool is not None:
            db._pool.close()
        with admin_conn() as c:
            c.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        print(f"(dropped schema {SCHEMA})")
    failed = [x for x in RESULTS if x[0] == "FAIL"]
    print("\n=====================")
    print(f"TOTAL: {len(RESULTS)}  PASS: {len(RESULTS) - len(failed)}  FAIL: {len(failed)}")
    for f in failed:
        print("  FAIL:", f[1], f[2])
    return 1 if failed else 0


def _run_in_schema():
    import server.db as db

    def pinned(conn):
        conn.prepare_threshold = None
        conn.execute(f"SET search_path TO {SCHEMA}")
        conn.commit()

    db._disable_server_side_prepare = pinned

    from fastapi.testclient import TestClient

    from server.email_service import EmailSendError
    from server.main import app
    from server.routers import auth as auth_router

    conn = db.connect()
    db.init_db(conn)
    db.seed(conn)
    db.backfill_vendor_categories(conn)
    conn.close()

    settings.payment_provider = "sandbox"
    settings.otp_resend_cooldown_seconds = 0

    sent_codes = {}

    def capture_otp(to_email, first_name, code):
        sent_codes[to_email] = code

    auth_router.send_otp_email = capture_otp

    J = TestClient(app)
    future = dt.date.today() + dt.timedelta(days=30)

    # --- health: every component reachable ----------------------------------
    r = J.get("/api/health")
    check("health 200 with the database reachable", r.status_code == 200 and r.json()["components"]["database"] == "ok",
          r.text)

    # --- bootstrap (anonymous) ----------------------------------------------
    r = J.get("/api/bootstrap")
    check("bootstrap anon 200", r.status_code == 200, f"status={r.status_code}")
    data = r.json()
    check("bootstrap has config", "config" in data and data["config"]["currency"] == "TZS")
    check("anon sees approved-vendor products only",
          all(p["vendor_id"] == "usr-2" for p in data["products"]),
          f"vendors={sorted({p['vendor_id'] for p in data['products']})}")

    # --- registration with emailed verification code ---------------------------
    r = J.post("/api/auth/register", json={
        "first_name": "Test", "last_name": "User", "username": "testuser",
        "email": "test@example.com", "password": "TestPass123!", "phone": "+255 700 000 000",
    })
    check("register 201, pending email verification", r.status_code == 201 and r.json().get("pending_verification") is True,
          f"status={r.status_code} {r.text[:120]}")
    check("no session before the email is verified", J.cookies.get("agiza_session") is None)
    check("verification code handed to the email adapter", len(sent_codes.get("test@example.com", "")) == 6)
    r = J.post("/api/auth/login", json={"email_or_username": "testuser", "password": "TestPass123!"})
    check("unverified account cannot log in", r.status_code == 403, f"status={r.status_code}")
    wrong = "000000" if sent_codes.get("test@example.com") != "000000" else "111111"
    r = J.post("/api/auth/verify-otp", json={"email": "test@example.com", "code": wrong})
    check("wrong code rejected", r.status_code == 400, f"status={r.status_code}")
    r = J.post("/api/auth/verify-otp", json={"email": "test@example.com", "code": sent_codes["test@example.com"]})
    check("correct code verifies and signs in", r.status_code == 200 and J.cookies.get("agiza_session") is not None,
          f"status={r.status_code}")

    r = J.post("/api/auth/register", json={
        "first_name": "Test", "last_name": "User", "username": "testuser2",
        "email": "test@example.com", "password": "TestPass123!",
    })
    check("duplicate email rejected", r.status_code == 409)
    r = J.post("/api/auth/register", json={"first_name": "T", "last_name": "U", "username": "x",
                                           "email": "bad", "password": "short"})
    check("invalid sign-up -> 422 with a readable message", r.status_code == 422 and isinstance(r.json()["detail"], str),
          r.json().get("detail", ""))

    # --- email component failure ----------------------------------------------------
    def failing_email(to_email, first_name, code):
        raise EmailSendError("Could not reach Resend: simulated outage")

    auth_router.send_otp_email = failing_email
    J.cookies.clear()
    r = J.post("/api/auth/register", json={
        "first_name": "Mail", "last_name": "Down", "username": "maildown",
        "email": "maildown@example.com", "password": "TestPass123!",
    })
    check("email outage: account still created (201)", r.status_code == 201, f"status={r.status_code}")
    r = J.post("/api/auth/resend-otp", json={"email": "maildown@example.com"})
    check("email outage: resend reports 503 instead of crashing", r.status_code == 503, f"status={r.status_code}")
    auth_router.send_otp_email = capture_otp

    # --- login ------------------------------------------------------------------------
    r = J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})
    check("login elena", r.status_code == 200, f"status={r.status_code} {r.text[:120]}")
    check("login wrong password", J.post("/api/auth/login", json={
        "email_or_username": "elena@example.com", "password": "wrong"}).status_code == 401)
    J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})

    # --- catalog gating (Zenith pending => not visible) -------------------------------
    ids = {p["id"] for p in J.get("/api/catalog").json()["products"]}
    check("zenith products hidden while pending", "prod-3" not in ids and "prod-6" not in ids, f"visible={sorted(ids)}")

    # --- cart + checkout (server totals, stock decrement) -------------------------------
    r = J.post("/api/cart/items", json={"product_id": "prod-1", "quantity": 2})
    check("add to cart", r.status_code == 201, r.text[:120])
    check("cart subtotal = 2*649974", abs(r.json()["subtotal"] - 1299948) < 1, str(r.json().get("subtotal")))

    r = J.get("/api/checkout/summary")
    check("checkout summary 200", r.status_code == 200, r.text[:120])
    totals = r.json()["totals"]
    expected_total = round(1299948 * 1.05, 2)  # over the free-shipping threshold, 5% tax
    check("checkout totals consistent (display == charge)", abs(totals["total_amount"] - expected_total) < 1,
          f"subtotal={totals['subtotal']} tax={totals['tax_amount']} ship={totals['shipping_fee']} total={totals['total_amount']}")

    before_stock = J.get("/api/catalog/products/prod-1").json()["product"]["stock_quantity"]
    r = J.post("/api/checkout", json={
        "shipping_recipient": "Elena Vance", "shipping_street": "12 Samora Avenue", "shipping_city": "Dar es Salaam",
        "shipping_state": "Dar es Salaam", "shipping_postal": "11101", "shipping_phone": "+255 712 345 678",
        "payment_method": "card",
    })
    check("checkout 201", r.status_code == 201, f"status={r.status_code} {r.text[:160]}")
    ores = r.json()
    check("checkout returns order with payment", len(ores["orders"]) == 1 and ores["orders"][0]["payment"]["status"] == "paid",
          str(ores)[:160])
    check("sandbox flagged", ores["sandboxMode"] is True)
    after_stock = J.get("/api/catalog/products/prod-1").json()["product"]["stock_quantity"]
    check("stock decremented by 2", before_stock - after_stock == 2, f"{before_stock}->{after_stock}")
    check("cart cleared after checkout", J.get("/api/cart").json()["count"] == 0)

    # --- vendor notification and data isolation ---------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "contact@apextech.com", "password": "Apex@Agiza2026"})
    notifs = J.get("/api/notifications").json()["notifications"]
    check("vendor got order notification", any("New Order Received" in n["title"] for n in notifs),
          str([n["title"] for n in notifs])[:160])
    prods = J.get("/api/vendor/products").json()["products"]
    check("vendor sees own products only", all(p["vendor_id"] == "usr-2" for p in prods),
          f"vendors={sorted({p['vendor_id'] for p in prods})}")
    r = J.patch("/api/vendor/bookings/bk-89422", json={"status": "confirmed"})
    check("vendor cannot touch other vendor's booking", r.status_code == 404, f"status={r.status_code}")

    # --- bookings lifecycle -------------------------------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})
    r = J.post("/api/bookings", json={
        "product_id": "prod-2", "booking_date": future.isoformat(), "time_slot": "09:00 AM",
        "customer_phone": "+255 712 345 678", "special_requirements": "test",
    })
    check("create booking", r.status_code == 201, r.text[:120])
    bk_id = r.json()["booking"]["id"]
    check("booking starts pending (no auto-confirm)", r.json()["booking"]["status"] == "pending")
    J.post("/api/auth/login", json={"email_or_username": "contact@apextech.com", "password": "Apex@Agiza2026"})
    r = J.patch(f"/api/vendor/bookings/{bk_id}", json={"status": "confirmed"})
    check("vendor confirms booking", r.status_code == 200 and r.json()["booking"]["status"] == "confirmed", r.text[:120])
    new_date = (future + dt.timedelta(days=1)).isoformat()
    r = J.post(f"/api/vendor/bookings/{bk_id}/reschedule", params={"new_date": new_date, "new_slot": "11:00 AM"})
    check("reschedule updates the date", r.status_code == 200 and r.json()["booking"]["booking_date"] == new_date,
          r.text[:120])

    # --- admin approval makes a vendor visible --------------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "Admin/Gatxn", "password": "Admin@123"})
    r = J.get("/api/admin/dashboard")
    check("admin dashboard real numbers", r.status_code == 200 and r.json()["users"] >= 5, r.text[:120])
    r = J.post("/api/admin/vendors/usr-3/review", json={"decision": "approve", "feedback": "Approved"})
    check("admin approves zenith", r.status_code == 200 and r.json()["vendor_status"] == "APPROVED", r.text[:120])
    J.post("/api/auth/login", json={"email_or_username": "hello@zenithwellness.com", "password": "Zenith@Agiza2026"})
    ids = {p["id"] for p in J.get("/api/catalog").json()["products"]}
    check("zenith products appear after approval", "prod-3" in ids and "prod-6" in ids, str(sorted(ids)))

    # --- authorisation and static-file protection -------------------------------------------------
    J.post("/api/auth/login", json={"email_or_username": "elena@example.com", "password": "Elena@Agiza2026"})
    check("customer blocked from admin API", J.get("/api/admin/dashboard").status_code == 403)
    check(".env not servable", J.get("/.env").status_code == 404)
    check("path traversal blocked", J.get("/api/../.env").status_code in (404, 403))

    # --- logout -------------------------------------------------------------------------------------
    check("logout", J.post("/api/auth/logout").status_code == 200)
    check("me returns 401 after logout", J.get("/api/auth/me").status_code == 401)


if __name__ == "__main__":
    report_path = os.environ.get("REPORT_PATH", "")
    try:
        code = run_tests()
    except Exception:
        traceback.print_exc()
        code = 1
    if report_path:
        failed = [x for x in RESULTS if x[0] == "FAIL"]
        lines = [f"[{s}] {n} {e}".rstrip() for s, n, e in RESULTS]
        lines.append(f"TOTAL={len(RESULTS)} PASS={len(RESULTS) - len(failed)} FAIL={len(failed)}")
        with open(report_path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    sys.exit(code)
