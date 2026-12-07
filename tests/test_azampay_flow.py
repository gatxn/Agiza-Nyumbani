"""End-to-end test of the online-payment lifecycle (AzamPay) against the real
FastAPI app with the AzamPay HTTP layer faked.

SAFETY: this never touches the application's real tables. It creates a private
Postgres schema (``azp_test``), points every connection at it, builds a fresh
copy of the app schema and seed data inside it, runs the tests there, and
finally drops only that schema. It needs DATABASE_URL (from .env) but no
disposable database.

Run: python tests/test_azampay_flow.py
"""

import base64
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ["RATE_LIMIT_CHECKOUT_PER_MIN"] = "1000"   # read at import time

import psycopg  # noqa: E402

from server.config import settings  # noqa: E402

SCHEMA = "azp_test"
assert SCHEMA == "azp_test"

if not settings.database_url:
    print("DATABASE_URL is not set.")
    sys.exit(2)

RESULTS = []


def check(name, cond, extra=""):
    RESULTS.append(bool(cond))
    print(f"[{'PASS' if cond else 'FAIL'}] {name} {extra}")
    return bool(cond)


def admin_conn():
    return psycopg.connect(settings.database_url, autocommit=True)


def run():
    with admin_conn() as c:
        c.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        c.execute(f"CREATE SCHEMA {SCHEMA}")

    try:
        _run_in_schema()
    finally:
        with admin_conn() as c:
            c.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        print(f"(dropped schema {SCHEMA})")


def _run_in_schema():
    import server.db as db

    def pinned(conn):
        conn.prepare_threshold = None
        conn.execute(f"SET search_path TO {SCHEMA}")
        conn.commit()

    db._disable_server_side_prepare = pinned

    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding, rsa
    from fastapi.testclient import TestClient

    from server import payments
    from server.main import app
    from server.routers import checkout as checkout_router
    from server.routers.vendor import _VENDOR_VISIBLE as VENDOR_VISIBLE
    from server.security import hash_password

    conn = db.connect()
    db.init_db(conn)
    db.seed(conn)
    db.backfill_vendor_categories(conn)
    conn.commit()

    # --- configuration under test -------------------------------------------
    settings.payment_provider = "azampay"
    settings.azampay_env = "sandbox"
    settings.azampay_app_name, settings.azampay_client_id, settings.azampay_client_secret = "app", "cid", "csecret"
    settings.azampay_callback_password = "cb-pass"
    settings.azampay_allow_short_signature = False
    settings.payment_intent_ttl_minutes = 15

    initiate_calls = []
    behaviour = {"mode": "ok"}   # ok | refuse | timeout

    def fake_http(method, url, headers=None, body=None, timeout=20):
        if url.endswith("/AppRegistration/GenerateToken"):
            return 200, {"data": {"accessToken": "TOK", "expire": "2999-01-01T00:00:00Z"}, "success": True}
        if url.endswith("/azampay/mno/checkout"):
            initiate_calls.append(body)
            if behaviour["mode"] == "refuse":
                return 200, {"success": False, "message": "Invalid account"}
            if behaviour["mode"] == "timeout":
                raise payments.PaymentGatewayError("We could not reach the payment provider.", "timeout", definitive=False)
            return 200, {"transactionId": f"TX-{len(initiate_calls)}", "message": "sent", "success": True}
        return 404, {}

    payments._http_json = fake_http
    payments._token_cache.update({"token": None, "expires_at": 0.0})

    # --- fixtures: a verified customer, and a product to buy ----------------
    salt, pwd = hash_password("CustPass123!")
    now = db.utcnow_iso()
    for uid, uname in (("usr-azp1", "azp_cust1"), ("usr-azp2", "azp_cust2")):
        conn.execute(
            """INSERT INTO users (id, username, email, role, password_salt, password_hash, auth_provider,
               profile_image, first_name, last_name, phone, current_mode, vendor_status, is_verified,
               is_active, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (uid, uname, f"{uname}@example.com", "USER", salt, pwd, "LOCAL", "", "Azp", "Tester", "+255700000000",
             "CUSTOMER", "NOT_VENDOR", 1, 1, now, now))
    conn.commit()

    product = conn.execute(
        """SELECT p.* FROM products p JOIN users u ON u.id = p.vendor_id
           WHERE p.type = 'product' AND p.status = 'active' AND p.stock_quantity >= 10
             AND u.vendor_status = 'APPROVED' AND u.is_active = 1 LIMIT 1""").fetchone()
    pid, vendor_id = product["id"], product["vendor_id"]

    def stock():
        return conn.execute("SELECT stock_quantity FROM products WHERE id = ?", (pid,)).fetchone()["stock_quantity"]

    def cart_qty(uid):
        r = conn.execute("SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?", (uid, pid)).fetchone()
        return r["quantity"] if r else 0

    def count(sql, params=()):
        return conn.execute(sql, params).fetchone()["c"]

    client = TestClient(app)
    other = TestClient(app)
    for cl, uname in ((client, "azp_cust1"), (other, "azp_cust2")):
        r = cl.post("/api/auth/login", json={"email_or_username": uname, "password": "CustPass123!"})
        check(f"login {uname}", r.status_code == 200, r.text[:120])

    base_stock = stock()

    def checkout(cl=None, **over):
        cl = cl or client
        payload = {
            "shipping_recipient": "Azp Tester", "shipping_street": "1 Test Street", "shipping_city": "Dar es Salaam",
            "payment_method": "mobile_money", "mobile_provider": "Mpesa", "mobile_number": "0712 345 678",
        }
        payload.update(over)
        return cl.post("/api/checkout", json=payload)

    def fill_cart(cl=None, qty=2):
        cl = cl or client
        r = cl.post("/api/cart/items", json={"product_id": pid, "quantity": qty})
        assert r.status_code in (200, 201), r.text

    def cb(payload, auth=True):
        body = dict(payload)
        if auth:
            body.setdefault("password", "cb-pass")
        return client.post("/api/payments/azampay/callback", json=body)

    def intent_row(iid):
        return conn.execute("SELECT * FROM payment_intents WHERE id = ?", (iid,)).fetchone()

    # --- config exposure -------------------------------------------------------
    cfg = client.get("/api/config").json()
    check("config advertises mobile money + COD", cfg["paymentMethods"] == ["mobile_money", "cash_delivery"], str(cfg["paymentMethods"]))
    check("config marks AzamPay sandbox env as test mode", cfg["sandboxMode"] is True)
    check("config leaks no secret", "csecret" not in str(cfg) and "cb-pass" not in str(cfg))

    # === 1. happy path =========================================================
    fill_cart(qty=2)
    r = checkout()
    check("online checkout 201", r.status_code == 201, r.text[:200])
    res = r.json()
    pay = res["payment"]
    iid = pay["intentId"]
    order = res["orders"][0]
    check("order is created awaiting payment", order["payment_status"] == "pending" and order["payment_intent_id"] == iid)
    check("payment is pending", pay["status"] == "pending" and pay["network"] == "Mpesa")
    check("phone is masked in the response", pay["phone"] == "255******678" and "712345678" not in str(res))
    check("stock reserved", stock() == base_stock - 2)
    check("cart emptied", cart_qty("usr-azp1") == 0)
    check("gateway called once with whole-shilling amount and our intent id",
          len(initiate_calls) == 1 and initiate_calls[0]["externalId"] == iid
          and isinstance(initiate_calls[0]["amount"], int) and initiate_calls[0]["amount"] == pay["amount"]
          and initiate_calls[0]["accountNumber"] == "255712345678" and initiate_calls[0]["provider"] == "Mpesa", str(initiate_calls[-1]))
    check("NO delivery before payment", count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (order["id"],)) == 0)
    check("NO vendor notification before payment",
          count("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND message LIKE ?", (vendor_id, f"%{order['order_number']}%")) == 0)
    check("intent holds the stored gateway tx id", intent_row(iid)["gateway_transaction_id"] == "TX-1")
    check("only the masked phone is stored", intent_row(iid)["msisdn_masked"] == "255******678")

    check("customer cannot cancel an order with payment in progress",
          client.post(f"/api/orders/{order['id']}/cancel").status_code == 409)
    check("another customer cannot read the intent", other.get(f"/api/payments/intents/{iid}").status_code == 404)
    check("owner can poll it as pending", client.get(f"/api/payments/intents/{iid}").json()["intent"]["status"] == "pending")

    # --- callback authentication ---------------------------------------------
    good = {"utilityref": iid, "externalreference": "EXT-1", "transactionstatus": "success", "operator": "Mpesa",
            "amount": str(pay["amount"]), "transid": "T-100", "mnoreference": "MNO-777", "msisdn": "255712345678"}
    r = client.post("/api/payments/azampay/callback", json={**good, "password": "WRONG"})
    check("callback with wrong password and no signature -> 401", r.status_code == 401)
    r = client.post("/api/payments/azampay/callback", json=dict(good))
    check("callback with no authentication -> 401", r.status_code == 401)
    check("order still unpaid after rejected callbacks", intent_row(iid)["status"] == "pending")

    r = cb({**good, "reference": "who-cares"})
    check("authentic success callback -> 200 paid", r.status_code == 200 and r.json()["result"] == "paid", r.text)
    o = conn.execute("SELECT * FROM orders WHERE id = ?", (order["id"],)).fetchone()
    check("order is now paid with the gateway reference", o["payment_status"] == "paid" and o["payment_reference"] == "MNO-777")
    check("ledger row paid", conn.execute("SELECT status, reference FROM payments WHERE order_id = ?", (order["id"],)).fetchone()
          == {"status": "paid", "reference": "MNO-777"})
    check("delivery now exists", count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (order["id"],)) == 1)
    check("vendor notified after payment",
          count("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND message LIKE ?", (vendor_id, f"%{order['order_number']}%")) == 1)
    check("customer notified", count("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title = 'Payment received'", ("usr-azp1",)) == 1)
    stored = intent_row(iid)["callback_payload"]
    check("stored callback excludes the callback password and signature", "cb-pass" not in stored and '"password":' not in stored and '"signature":' not in stored)

    r = cb(good)
    check("duplicate callback is idempotent", r.status_code == 200 and r.json()["result"] == "already_paid")
    check("no duplicate delivery or notifications",
          count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (order["id"],)) == 1
          and count("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND message LIKE ?", (vendor_id, f"%{order['order_number']}%")) == 1)
    r = cb({**good, "transactionstatus": "failure"})
    check("a late failure callback cannot undo a paid order", conn.execute("SELECT payment_status FROM orders WHERE id = ?", (order["id"],)).fetchone()["payment_status"] == "paid")
    st = client.get(f"/api/payments/intents/{iid}").json()
    check("status endpoint returns paid + receipt orders", st["intent"]["status"] == "paid" and st["orders"][0]["id"] == order["id"]
          and st["orders"][0]["payment"]["status"] == "paid")
    check("paid order can no longer be cancelled by the customer", client.post(f"/api/orders/{order['id']}/cancel").status_code == 409)
    check("cancel-payment on a paid intent -> 409", client.post(f"/api/payments/intents/{iid}/cancel").status_code == 409)

    # === 2. declined by the customer's phone ====================================
    fill_cart(qty=3)
    s0 = stock()
    r = checkout(); iid2 = r.json()["payment"]["intentId"]; o2 = r.json()["orders"][0]["id"]
    check("stock reserved for 2nd checkout", stock() == s0 - 3)
    r = cb({"utilityref": iid2, "externalreference": "E2", "transactionstatus": "failure", "operator": "Mpesa"})
    check("failure callback accepted", r.status_code == 200 and r.json()["result"] == "failed", r.text)
    check("declined: order cancelled and payment failed", conn.execute("SELECT order_status, payment_status FROM orders WHERE id = ?", (o2,)).fetchone()
          == {"order_status": "cancelled", "payment_status": "failed"})
    check("declined: stock returned", stock() == s0)
    check("declined: cart restored", cart_qty("usr-azp1") == 3)
    check("declined: intent failed with reason", intent_row(iid2)["status"] == "failed" and intent_row(iid2)["failure_reason"] == "declined")
    check("declined: no delivery/vendor noise", count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (o2,)) == 0)
    sp = client.get(f"/api/payments/intents/{iid2}").json()["intent"]
    check("status endpoint reports declined", sp["status"] == "failed" and sp["failureReason"] == "declined")

    # === 3. expiry + late payment ===================================================
    s0 = stock()
    r = checkout(); iid3 = r.json()["payment"]["intentId"]; o3 = r.json()["orders"][0]["id"]
    check("3: stock reserved", stock() == s0 - 3)   # cart still had 3 from the declined payment
    conn.execute("UPDATE payment_intents SET expires_at = ? WHERE id = ?", (db.now_ms() - 1000, iid3)); conn.commit()
    sp = client.get(f"/api/payments/intents/{iid3}").json()["intent"]
    check("expired intent reported as failed/expired", sp["status"] == "failed" and sp["failureReason"] == "expired", str(sp))
    check("expired: stock returned and cart restored", stock() == s0 and cart_qty("usr-azp1") == 3)
    admins_before = count("SELECT COUNT(*) c FROM notifications WHERE title = 'Payment received for cancelled order'")
    r = cb({"utilityref": iid3, "externalreference": "E3", "transactionstatus": "success", "operator": "Mpesa",
            "amount": str(client.get(f"/api/payments/intents/{iid3}").json()["intent"]["amount"]), "mnoreference": "LATE-1"})
    check("late success after expiry -> late_payment", r.status_code == 200 and r.json()["result"] == "late_payment", r.text)
    check("late payment recorded as paid money", conn.execute("SELECT status FROM payments WHERE order_id = ?", (o3,)).fetchone()["status"] == "paid")
    check("late payment: order stays cancelled, no delivery", conn.execute("SELECT order_status FROM orders WHERE id = ?", (o3,)).fetchone()["order_status"] == "cancelled"
          and count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (o3,)) == 0)
    check("late payment alerts admins for a refund",
          count("SELECT COUNT(*) c FROM notifications WHERE title = 'Payment received for cancelled order'") > admins_before)
    check("late payment: stock NOT re-taken", stock() == s0)

    # === 4. amount mismatch =========================================================
    s0 = stock()
    r = checkout(); iid4 = r.json()["payment"]["intentId"]; o4 = r.json()["orders"][0]["id"]
    r = cb({"utilityref": iid4, "externalreference": "E4", "transactionstatus": "success", "operator": "Mpesa", "amount": "100", "mnoreference": "BAD"})
    check("wrong amount is never accepted as paid", r.status_code == 200 and r.json()["result"] == "amount_mismatch", r.text)
    check("mismatch: order cancelled, stock + cart restored",
          conn.execute("SELECT order_status, payment_status FROM orders WHERE id = ?", (o4,)).fetchone()["payment_status"] == "failed"
          and stock() == s0 and cart_qty("usr-azp1") >= 3)
    check("mismatch alerts admins", count("SELECT COUNT(*) c FROM notifications WHERE title = 'Payment amount mismatch'") >= 1)

    # === 5. customer cancels the pending payment ====================================
    s0 = stock()
    r = checkout(); iid5 = r.json()["payment"]["intentId"]
    r = client.post(f"/api/payments/intents/{iid5}/cancel")
    check("customer can cancel an unpaid checkout", r.status_code == 200 and r.json()["intent"]["failureReason"] == "cancelled", r.text)
    check("cancel: stock + cart restored", stock() == s0 and cart_qty("usr-azp1") >= 3)
    check("cancel is idempotent", client.post(f"/api/payments/intents/{iid5}/cancel").status_code == 200)

    # === 6. gateway refuses outright ===================================================
    s0 = stock(); orders_before = count("SELECT COUNT(*) c FROM orders")
    behaviour["mode"] = "refuse"
    r = checkout()
    check("gateway refusal -> 502 with a safe message", r.status_code == 502 and "Invalid account" not in r.text, r.text)
    check("refusal: stock + cart restored", stock() == s0 and cart_qty("usr-azp1") >= 3)
    check("refusal: no live pending order left",
          count("SELECT COUNT(*) c FROM orders WHERE customer_id = 'usr-azp1' AND order_status <> 'cancelled' AND payment_status = 'pending'") == 0)

    # === 7. gateway outcome unknown (timeout) ============================================
    behaviour["mode"] = "timeout"
    r = checkout()
    check("timeout keeps the payment pending instead of failing it", r.status_code == 201 and r.json()["payment"]["status"] == "pending", r.text[:200])
    iid7 = r.json()["payment"]["intentId"]
    check("timeout: intent still pending", intent_row(iid7)["status"] == "pending")
    behaviour["mode"] = "ok"
    client.post(f"/api/payments/intents/{iid7}/cancel")

    # === 8. input validation ==================================================================
    behaviour["mode"] = "ok"
    n_calls = len(initiate_calls)
    check("invalid phone -> 422", checkout(mobile_number="12345").status_code == 422)
    check("missing network -> 422", checkout(mobile_provider=None).status_code == 422)
    check("unknown network -> 422", checkout(mobile_provider="Venmo").status_code == 422)
    check("card is not offered live -> 422", checkout(payment_method="card").status_code == 422)
    check("validation failures never call the gateway", len(initiate_calls) == n_calls)
    original_cap = checkout_router.AZAMPAY_MAX_AMOUNT
    checkout_router.AZAMPAY_MAX_AMOUNT = 100
    r = checkout()
    check("amount over the provider limit -> 422 and nothing reserved", r.status_code == 422 and "limited" in r.text and cart_qty("usr-azp1") >= 3, r.text[:160])
    checkout_router.AZAMPAY_MAX_AMOUNT = original_cap

    # === 9. vendor visibility of unpaid orders ================================================
    r = checkout(); iid9 = r.json()["payment"]["intentId"]; o9 = r.json()["orders"][0]["id"]
    vend_hidden = count(f"SELECT COUNT(*) c FROM orders WHERE id = ? AND {VENDOR_VISIBLE}", (o9,)) == 0
    check("unpaid online order is hidden from the vendor", vend_hidden)
    # signature-based authentication (the production path)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    payments._pubkey_cache["key"], payments._pubkey_cache["fetched_at"] = pem, time.time()
    amount9 = intent_row(iid9)["amount"]
    sig_payload = {"utilityref": iid9, "externalreference": "E9", "transactionstatus": "success", "operator": "Airtel",
                   "amount": str(int(amount9)), "mnoreference": "SIG-1"}
    signed = base64.b64encode(key.sign(f"{iid9}E9successAirtel".encode(), padding.PKCS1v15(), hashes.SHA256())).decode()
    r = client.post("/api/payments/azampay/callback", json={**sig_payload, "signature": signed})
    check("RSA-signed callback (no password) marks the order paid", r.status_code == 200 and r.json()["result"] == "paid", r.text)
    r = client.post("/api/payments/azampay/callback", json={**sig_payload, "utilityref": "pi-doesnotexist", "signature": signed})
    check("a forged reference breaks the signature -> 401", r.status_code == 401, r.text)
    r = cb({**good, "utilityref": "pi-doesnotexist", "externalreference": "nope", "reference": "nope"})
    check("an authentic callback for an unknown reference is acknowledged and ignored", r.status_code == 200 and r.json()["result"] == "ignored", r.text)
    check("paid order visible to the vendor", count(f"SELECT COUNT(*) c FROM orders WHERE id = ? AND {VENDOR_VISIBLE}", (o9,)) == 1)

    # === 10. cash on delivery under AzamPay ===================================================
    fill_cart(qty=1)
    r = checkout(payment_method="cash_delivery", mobile_provider=None, mobile_number=None)
    cod = r.json()["orders"][0]
    calls_before_cod = len(initiate_calls)
    check("COD checkout 201 with payment pending and no payment intent",
          r.status_code == 201 and r.json()["payment"]["status"] == "pending" and "intentId" not in r.json()["payment"], r.text[:200])
    check("COD never calls the gateway", len(initiate_calls) == calls_before_cod)
    check("COD order confirmed immediately (delivery + vendor notified)",
          count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (cod["id"],)) == 1)
    check("COD payment row is cash/pending", conn.execute("SELECT provider, status FROM payments WHERE order_id = ?", (cod["id"],)).fetchone()
          == {"provider": "cash", "status": "pending"})
    from server.payment_flow import mark_cod_paid_if_due
    mark_cod_paid_if_due(conn, cod["id"], db.utcnow_iso()); conn.commit()
    check("COD becomes paid when delivered", conn.execute("SELECT payment_status FROM orders WHERE id = ?", (cod["id"],)).fetchone()["payment_status"] == "paid"
          and conn.execute("SELECT status FROM payments WHERE order_id = ?", (cod["id"],)).fetchone()["status"] == "paid")
    mark_cod_paid_if_due(conn, o9, db.utcnow_iso()); conn.commit()
    check("mark_cod_paid_if_due leaves a non-COD order untouched", conn.execute("SELECT payment_method FROM orders WHERE id = ?", (o9,)).fetchone()["payment_method"] == "mobile_money")
    settings.cash_on_delivery_enabled = False
    fill_cart(qty=1)
    check("COD can be disabled by configuration", checkout(payment_method="cash_delivery").status_code == 422)
    settings.cash_on_delivery_enabled = True

    # === 11. misconfiguration never falls back to sandbox ========================================
    settings.azampay_client_secret = ""
    r = checkout()
    check("missing credentials -> 503 (no silent sandbox fallback)", r.status_code == 503 and "SANDBOX" not in r.text.upper(), r.text)
    settings.azampay_client_secret = "csecret"

    # === 12. the old sandbox provider still works for development =================================
    settings.payment_provider = "sandbox"
    client.get("/api/cart")  # noqa
    r = checkout(payment_method="card", mobile_provider=None, mobile_number=None)
    sb = r.json()
    check("PAYMENT_PROVIDER=sandbox still pays instantly (dev mode)", r.status_code == 201 and sb["orders"][0]["payment_status"] == "paid"
          and sb["payment"]["status"] == "paid" and sb["sandboxMode"] is True, r.text[:200])
    check("sandbox order dispatches normally", count("SELECT COUNT(*) c FROM deliveries WHERE order_id = ?", (sb["orders"][0]["id"],)) == 1)
    settings.payment_provider = "azampay"

    # === 13. callbacks are refused when AzamPay is not the active provider =======================
    settings.payment_provider = "sandbox"
    check("callback endpoint is 404 when AzamPay is not enabled", cb(good).status_code == 404)
    settings.payment_provider = "azampay"

    # === 14. booking payments ==================================================================
    svc = conn.execute(
        """SELECT p.* FROM products p JOIN users u ON u.id = p.vendor_id
           WHERE p.type = 'service' AND p.status = 'active' AND u.vendor_status = 'APPROVED' LIMIT 1""").fetchone()
    slot = (__import__("json").loads(svc["availability_slots"] or "[]") or ["09:00 AM"])[0]
    svc_vendor = svc["vendor_id"]

    def new_booking(cl=None, confirm=True):
        cl = cl or client
        r = cl.post("/api/bookings", json={"product_id": svc["id"], "booking_date": "2027-03-01", "time_slot": slot,
                                           "customer_phone": "0712345678", "payment_option": "pay_now"})
        assert r.status_code == 201, r.text
        bid = r.json()["booking"]["id"]
        if confirm:
            conn.execute("UPDATE bookings SET status = 'confirmed' WHERE id = ?", (bid,)); conn.commit()
        return bid

    def pay(bid, cl=None, **over):
        payload = {"mobile_provider": "Airtel", "mobile_number": "0754 111 222"}
        payload.update(over)
        return (cl or client).post(f"/api/bookings/{bid}/pay", json=payload)

    def booking_row(bid):
        return conn.execute("SELECT * FROM bookings WHERE id = ?", (bid,)).fetchone()

    b1 = new_booking(confirm=False)
    check("cannot pay an unconfirmed booking", pay(b1).status_code == 409)
    conn.execute("UPDATE bookings SET status = 'confirmed' WHERE id = ?", (b1,)); conn.commit()
    check("another customer cannot pay my booking", pay(b1, cl=other).status_code == 403)
    calls0 = len(initiate_calls)
    check("invalid phone rejected", pay(b1, mobile_number="123").status_code == 422)
    check("unknown network rejected", pay(b1, mobile_provider="Nope").status_code == 422)
    check("rejected booking payments never call the gateway", len(initiate_calls) == calls0)
    r = pay(b1)
    check("booking pay starts a pending payment", r.status_code == 200 and r.json()["payment"]["status"] == "pending", r.text)
    bi = r.json()["payment"]["intentId"]
    expected_amount = int(round(booking_row(b1)["amount"]))
    check("gateway prompted once for the whole-shilling booking amount",
          len(initiate_calls) == calls0 + 1 and initiate_calls[-1]["amount"] == expected_amount
          and initiate_calls[-1]["externalId"] == bi and initiate_calls[-1]["provider"] == "Airtel", str(initiate_calls[-1]))
    check("intent is linked to the booking", intent_row(bi)["booking_id"] == b1)
    r = pay(b1)
    check("paying again resumes the same prompt (no second charge)", r.status_code == 200 and r.json()["payment"]["intentId"] == bi
          and len(initiate_calls) == calls0 + 1, r.text)
    check("booking is not paid before the callback", booking_row(b1)["payment_status"] != "paid")
    r = cb({"utilityref": bi, "externalreference": "B1", "transactionstatus": "success", "operator": "Airtel",
            "amount": str(expected_amount), "mnoreference": "BK-REF-1"})
    check("booking callback marks it paid", r.status_code == 200 and r.json()["result"] == "paid", r.text)
    check("booking payment_status is paid", booking_row(b1)["payment_status"] == "paid")
    check("booking ledger row is paid with the gateway reference",
          conn.execute("SELECT status, reference FROM payments WHERE booking_id = ?", (b1,)).fetchone()
          == {"status": "paid", "reference": "BK-REF-1"})
    check("vendor told the booking was paid",
          count("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title = 'Booking paid'", (svc_vendor,)) >= 1)
    st = client.get(f"/api/payments/intents/{bi}").json()
    check("status endpoint returns the paid booking", st["intent"]["status"] == "paid" and st["booking"]["id"] == b1)
    check("cannot pay an already-paid booking", pay(b1).status_code == 409)
    check("duplicate booking callback is idempotent", cb({"utilityref": bi, "transactionstatus": "success", "amount": str(expected_amount)}).json()["result"] == "already_paid")

    # cancelling a PAID booking tells the admins to refund
    refunds_before = count("SELECT COUNT(*) c FROM notifications WHERE title = 'Refund needed for cancelled booking'")
    check("customer can cancel the paid booking", client.post(f"/api/bookings/{b1}/cancel").status_code == 200)
    check("paid booking cancellation flags a refund",
          count("SELECT COUNT(*) c FROM notifications WHERE title = 'Refund needed for cancelled booking'") > refunds_before)

    # declined on the phone -> retry possible
    b2 = new_booking()
    bi2 = pay(b2).json()["payment"]["intentId"]
    cb({"utilityref": bi2, "externalreference": "B2", "transactionstatus": "failure", "operator": "Airtel"})
    check("declined booking payment leaves the booking unpaid but active",
          intent_row(bi2)["status"] == "failed" and booking_row(b2)["payment_status"] != "paid" and booking_row(b2)["status"] == "confirmed")
    r = pay(b2)
    check("customer can retry after a decline with a NEW prompt", r.status_code == 200 and r.json()["payment"]["intentId"] != bi2)
    bi2b = r.json()["payment"]["intentId"]

    # cancelling the booking while a prompt is outstanding, then the money arrives late
    check("cancel booking during pending payment", client.post(f"/api/bookings/{b2}/cancel").status_code == 200)
    check("pending booking payment is failed as cancelled", intent_row(bi2b)["status"] == "failed" and intent_row(bi2b)["failure_reason"] == "cancelled")
    late_before = count("SELECT COUNT(*) c FROM notifications WHERE title = 'Payment received for cancelled booking'")
    r = cb({"utilityref": bi2b, "externalreference": "B2b", "transactionstatus": "success", "operator": "Airtel",
            "amount": str(int(round(booking_row(b2)["amount"]))), "mnoreference": "LATE-BK"})
    check("late booking payment after cancellation is recorded and flagged", r.json()["result"] == "late_payment"
          and count("SELECT COUNT(*) c FROM notifications WHERE title = 'Payment received for cancelled booking'") > late_before
          and booking_row(b2)["status"] == "cancelled" and booking_row(b2)["payment_status"] != "paid")

    # wrong amount
    b3 = new_booking()
    bi3 = pay(b3).json()["payment"]["intentId"]
    r = cb({"utilityref": bi3, "externalreference": "B3", "transactionstatus": "success", "operator": "Airtel", "amount": "1"})
    check("booking payment with the wrong amount is not accepted", r.json()["result"] == "amount_mismatch" and booking_row(b3)["payment_status"] != "paid")

    # gateway refusal for a booking
    behaviour["mode"] = "refuse"
    b4 = new_booking()
    check("gateway refusal on a booking -> 502", pay(b4).status_code == 502)
    check("refused booking payment leaves no pending prompt",
          count("SELECT COUNT(*) c FROM payment_intents WHERE booking_id = ? AND status = 'pending'", (b4,)) == 0)
    behaviour["mode"] = "ok"

    # sandbox provider: dev-only instant payment
    settings.payment_provider = "sandbox"
    b5 = new_booking()
    r = pay(b5)
    check("sandbox provider pays a booking instantly (dev mode)", r.status_code == 200 and r.json()["payment"]["status"] == "paid"
          and booking_row(b5)["payment_status"] == "paid", r.text)
    settings.payment_provider = "azampay"

    conn.close()


if __name__ == "__main__":
    run()
    failed = sum(1 for r in RESULTS if not r)
    print(f"\n{len(RESULTS) - failed}/{len(RESULTS)} passed")
    sys.exit(1 if failed else 0)
