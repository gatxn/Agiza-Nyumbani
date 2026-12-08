"""End-to-end test of the Pesapal hosted-checkout payment flow against the real
FastAPI app and PostgreSQL, with Pesapal's HTTP API replaced by a fake.

SAFETY: like test_azampay_flow.py this never touches the application's real
tables. It creates a private schema (``pp_test``), builds the app schema and
seed data inside it, runs there and drops only that schema. Needs DATABASE_URL.

Run: python tests/test_pesapal_flow.py
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ["RATE_LIMIT_CHECKOUT_PER_MIN"] = "1000"

import psycopg  # noqa: E402

from server.config import settings  # noqa: E402

SCHEMA = "pp_test"
RESULTS = []


def check(name, cond, extra=""):
    RESULTS.append(bool(cond))
    print(f"[{'PASS' if cond else 'FAIL'}] {name} {extra}".rstrip())
    return bool(cond)


def admin_conn():
    return psycopg.connect(settings.database_url, autocommit=True)


def run():
    if not settings.database_url:
        print("DATABASE_URL is not set.")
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
    failed = RESULTS.count(False)
    print(f"{len(RESULTS) - failed}/{len(RESULTS)} passed")
    return 1 if failed else 0


def _run_in_schema():
    import server.db as db

    def pinned(conn):
        conn.prepare_threshold = None
        conn.execute(f"SET search_path TO {SCHEMA}")
        conn.commit()

    db._disable_server_side_prepare = pinned

    from fastapi.testclient import TestClient

    from server import payments
    from server.main import app
    from server.security import hash_password

    conn = db.connect()
    db.init_db(conn)
    db.seed(conn)
    db.backfill_vendor_categories(conn)
    salt, pwd = hash_password("CustPass123!")
    now = db.utcnow_iso()
    for uid, uname in (("usr-pp1", "pp_cust1"), ("usr-pp2", "pp_cust2")):
        conn.execute(
            """INSERT INTO users (id, username, email, role, password_salt, password_hash, auth_provider,
               profile_image, first_name, last_name, phone, current_mode, vendor_status, is_verified,
               is_active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (uid, uname, f"{uname}@example.com", "USER", salt, pwd, "LOCAL", "", "Pesa", "Tester",
             "+255700000000", "CUSTOMER", "NOT_VENDOR", 1, 1, now, now))
    conn.commit()

    # --- configuration and a fake Pesapal -------------------------------------
    settings.payment_provider = "pesapal"
    settings.pesapal_env = "sandbox"
    settings.pesapal_consumer_key, settings.pesapal_consumer_secret = "key", "secret"
    settings.public_base_url = "https://shop.example"
    settings.pesapal_ipn_id = ""
    payments._pesapal_cache.update({"token": None, "expires_at": 0.0, "ipn_id": None})

    fake = {"orders": {}, "registered_ipn": [], "submit": "ok", "counter": 0}

    def fake_http(method, url, headers=None, body=None, timeout=20):
        if url.endswith("/api/Auth/RequestToken"):
            ok = body == {"consumer_key": "key", "consumer_secret": "secret"}
            return (200, {"token": "TOK", "expiryDate": "2999-01-01T00:00:00Z", "error": None, "status": "200"}) if ok \
                else (401, {"error": {"code": "invalid_consumer_key_or_secret_provided"}})
        assert headers and headers.get("Authorization") == "Bearer TOK", "missing bearer token"
        if url.endswith("/api/URLSetup/RegisterIPN"):
            fake["registered_ipn"].append(body)
            return 200, {"ipn_id": "ipn-1", "url": body["url"], "error": None, "status": "200"}
        if url.endswith("/api/Transactions/SubmitOrderRequest"):
            if fake["submit"] == "refuse":
                return 200, {"error": {"code": "invalid_amount", "message": "Invalid amount"}, "status": "500"}
            fake["counter"] += 1
            tid = f"trk-{fake['counter']}"
            fake["orders"][tid] = {"ref": body["id"], "amount": body["amount"], "code": 0, "body": body}
            return 200, {"order_tracking_id": tid, "merchant_reference": body["id"], "error": None, "status": "200",
                         "redirect_url": f"https://cybqa.pesapal.com/pesapaliframe/PesapalIframe3/Index?OrderTrackingId={tid}"}
        if "/api/Transactions/GetTransactionStatus" in url:
            tid = url.split("orderTrackingId=")[1]
            o = fake["orders"].get(tid)
            if o is None:
                return 200, {"error": {"message": "not found"}, "status": "500", "status_code": 0}
            return 200, {"status_code": o["code"], "amount": o.get("paid_amount", o["amount"]), "currency": "TZS",
                         "confirmation_code": f"CONF-{tid}" if o["code"] == 1 else "", "payment_method": "MpesaTZ",
                         "merchant_reference": o["ref"], "payment_status_description": "x",
                         "error": None if o["code"] else {"message": "Pending Payment"}, "status": "200"}
        return 404, {}

    payments._http_json = fake_http

    def login(client, uname):
        r = client.post("/api/auth/login", json={"email_or_username": uname, "password": "CustPass123!"})
        assert r.status_code == 200, r.text
        return client

    client = login(TestClient(app), "pp_cust1")
    other = login(TestClient(app), "pp_cust2")

    product = conn.execute(
        """SELECT p.* FROM products p JOIN users u ON u.id = p.vendor_id WHERE p.type = 'product'
           AND p.status = 'active' AND p.stock_quantity >= 10 AND u.vendor_status = 'APPROVED' LIMIT 1""").fetchone()
    pid = product["id"]

    def stock():
        return conn.execute("SELECT stock_quantity FROM products WHERE id = ?", (pid,)).fetchone()["stock_quantity"]

    def intent(iid):
        return conn.execute("SELECT * FROM payment_intents WHERE id = ?", (iid,)).fetchone()

    def checkout(cl=None, method="pesapal"):
        cl = cl or client
        cl.post("/api/cart/items", json={"product_id": pid, "quantity": 2})
        return cl.post("/api/checkout", json={
            "shipping_recipient": "Pesa Tester", "shipping_street": "12 Samora Avenue", "shipping_city": "Dar es Salaam",
            "shipping_phone": "0712345678", "payment_method": method})

    def ipn(tid, ref):
        return client.get("/api/payments/pesapal/ipn", params={
            "OrderTrackingId": tid, "OrderMerchantReference": ref, "OrderNotificationType": "IPNCHANGE"})

    # --- configuration ---------------------------------------------------------
    cfg = client.get("/api/config").json()
    check("config offers Pesapal and cash on delivery", cfg["paymentMethods"] == ["pesapal", "cash_delivery"], str(cfg["paymentMethods"]))
    check("config marks the Pesapal sandbox as test mode", cfg["sandboxMode"] is True)
    check("config leaks no secret", "secret" not in str(cfg) and "key" not in str(cfg.get("paymentProvider")))

    # --- validation --------------------------------------------------------------
    check("card is not offered with Pesapal -> 422", checkout(method="card").status_code == 422)
    client.delete("/api/cart")

    # --- happy path ----------------------------------------------------------------
    s0 = stock()
    r = checkout()
    check("checkout 201 with a Pesapal redirect", r.status_code == 201 and r.json()["payment"]["redirectUrl"].startswith(
        "https://cybqa.pesapal.com/"), r.text[:200])
    pay = r.json()["payment"]
    iid = pay["intentId"]
    check("orders awaiting payment, stock reserved", r.json()["orders"][0]["payment_status"] == "pending" and stock() == s0 - 2)
    check("IPN URL registered once under PUBLIC_BASE_URL", fake["registered_ipn"] == [
        {"url": "https://shop.example/api/payments/pesapal/ipn", "ipn_notification_type": "GET"}], str(fake["registered_ipn"]))
    tid = intent(iid)["gateway_transaction_id"]
    sent = fake["orders"][tid]["body"]
    check("order sent with our intent id, whole-shilling amount and IPN id",
          sent["id"] == iid and sent["amount"] == float(pay["amount"]) and sent["notification_id"] == "ipn-1"
          and sent["currency"] == "TZS", str(sent)[:160])
    check("customer is sent back to /?payment_intent=<id>", sent["callback_url"] == f"https://shop.example/?payment_intent={iid}")
    check("no delivery before payment",
          conn.execute("SELECT COUNT(*) c FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE o.payment_intent_id = ?",
                       (iid,)).fetchone()["c"] == 0)

    r = ipn(tid, iid)
    check("IPN while unpaid -> acknowledged, still pending", r.json() == {"orderNotificationType": "IPNCHANGE",
          "orderTrackingId": tid, "orderMerchantReference": iid, "status": 200} and intent(iid)["status"] == "pending", r.text)
    check("another customer cannot read the payment", other.get(f"/api/payments/intents/{iid}").status_code == 404)

    fake["orders"][tid]["code"] = 1
    r = ipn("trk-forged", iid)
    check("IPN naming a different tracking id changes nothing", r.status_code == 200 and intent(iid)["status"] == "pending")
    r = ipn(tid, iid)
    check("IPN after payment -> intent paid", intent(iid)["status"] == "paid", r.text)
    order = conn.execute("SELECT * FROM orders WHERE payment_intent_id = ?", (iid,)).fetchone()
    check("order paid with Pesapal's confirmation code", order["payment_status"] == "paid" and order["payment_reference"] == f"CONF-{tid}")
    check("delivery created after payment",
          conn.execute("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (order["id"],)).fetchone()["c"] == 1)
    ipn(tid, iid)
    check("repeated IPN is idempotent (one delivery)",
          conn.execute("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (order["id"],)).fetchone()["c"] == 1)
    st = client.get(f"/api/payments/intents/{iid}").json()
    check("status endpoint returns paid with the orders", st["intent"]["status"] == "paid" and len(st["orders"]) == 1)

    # --- browser return confirms even without an IPN ---------------------------------
    r = checkout()
    iid2 = r.json()["payment"]["intentId"]
    tid2 = intent(iid2)["gateway_transaction_id"]
    fake["orders"][tid2]["code"] = 1
    st = client.get(f"/api/payments/intents/{iid2}").json()
    check("polling after return asks Pesapal and marks paid", st["intent"]["status"] == "paid", str(st["intent"]))

    # --- declined -------------------------------------------------------------------------
    s1 = stock()
    r = checkout()
    iid3 = r.json()["payment"]["intentId"]
    tid3 = intent(iid3)["gateway_transaction_id"]
    fake["orders"][tid3]["code"] = 2
    ipn(tid3, iid3)
    check("failed payment cancels orders and restores stock",
          intent(iid3)["status"] == "failed" and stock() == s1, f"stock {s1} -> {stock()}")
    check("items are back in the cart",
          conn.execute("SELECT quantity FROM cart_items WHERE user_id = 'usr-pp1' AND product_id = ?", (pid,)).fetchone() is not None)
    client.delete("/api/cart")

    # --- wrong amount ----------------------------------------------------------------------
    r = checkout()
    iid4 = r.json()["payment"]["intentId"]
    tid4 = intent(iid4)["gateway_transaction_id"]
    fake["orders"][tid4].update(code=1, paid_amount=1.0)
    ipn(tid4, iid4)
    check("amount mismatch is not accepted as paid", intent(iid4)["status"] == "failed"
          and (intent(iid4)["failure_reason"] or "").startswith("amount_mismatch"))
    client.delete("/api/cart")

    # --- unknown reference, refusal, missing configuration -----------------------------------
    r = ipn("trk-x", "pi-doesnotexist")
    check("IPN for an unknown payment is acknowledged and ignored", r.status_code == 200 and r.json()["status"] == 200)
    fake["submit"] = "refuse"
    s2 = stock()
    r = checkout()
    check("Pesapal refusal -> 502, reservation undone", r.status_code == 502 and stock() == s2, r.text[:160])
    fake["submit"] = "ok"
    client.delete("/api/cart")
    settings.pesapal_consumer_key = ""
    r = checkout()
    check("Pesapal without credentials -> 503", r.status_code == 503, r.text[:120])
    settings.pesapal_consumer_key = "key"
    client.delete("/api/cart")

    # --- booking payment --------------------------------------------------------------------
    svc = conn.execute(
        """SELECT p.* FROM products p JOIN users u ON u.id = p.vendor_id WHERE p.type = 'service'
           AND p.status = 'active' AND u.vendor_status = 'APPROVED' LIMIT 1""").fetchone()
    import json as _json
    slot = (_json.loads(svc["availability_slots"] or "[]") or ["09:00 AM"])[0]
    r = client.post("/api/bookings", json={"product_id": svc["id"], "booking_date": "2027-03-01", "time_slot": slot,
                                           "customer_phone": "0712345678", "payment_option": "pay_now"})
    bid = r.json()["booking"]["id"]
    conn.execute("UPDATE bookings SET status = 'confirmed' WHERE id = ?", (bid,))
    conn.commit()
    r = client.post(f"/api/bookings/{bid}/pay", json={})
    check("booking pay returns a Pesapal redirect", r.status_code == 200 and r.json()["payment"].get("redirectUrl"), r.text[:160])
    biid = r.json()["payment"]["intentId"]
    btid = intent(biid)["gateway_transaction_id"]
    fake["orders"][btid]["code"] = 1
    ipn(btid, biid)
    check("booking marked paid after Pesapal confirms",
          conn.execute("SELECT payment_status FROM bookings WHERE id = ?", (bid,)).fetchone()["payment_status"] == "paid")
    st = client.get(f"/api/payments/intents/{biid}").json()
    check("status endpoint names the booking", st["intent"].get("bookingId") == bid)


if __name__ == "__main__":
    sys.exit(run())
