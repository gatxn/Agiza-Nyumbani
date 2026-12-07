"""
PostgreSQL persistence layer.

Migrated from the original single-file SQLite database so the app can run as
multiple horizontally-scaled backend replicas behind a shared database — the
thing SQLite (single-writer, single-file) cannot safely do at scale.

`PgConnection` is a thin sqlite3.Connection-API-compatible wrapper around a
psycopg3 connection (`?`-placeholder `.execute()`/`.executemany()` that
returns a dict-row cursor, `.commit()`/`.rollback()`). This is deliberate: the
router layer's SQL and business logic did not need to change, only how a
connection is obtained and how placeholders are written on the wire.
"""

import json
import re
import uuid
from datetime import datetime, timezone

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  email         TEXT NOT NULL UNIQUE,
  role          TEXT NOT NULL DEFAULT 'USER',          -- USER | ADMIN
  password_salt TEXT,
  password_hash TEXT,
  auth_provider TEXT NOT NULL DEFAULT 'LOCAL',         -- LOCAL | GOOGLE
  google_id     TEXT,
  profile_image TEXT,
  first_name    TEXT,
  last_name     TEXT,
  phone         TEXT,
  address       TEXT,
  city          TEXT,
  state         TEXT,
  country       TEXT,
  postal_code   TEXT,
  current_mode  TEXT NOT NULL DEFAULT 'CUSTOMER',
  vendor_status TEXT NOT NULL DEFAULT 'NOT_VENDOR',    -- NOT_VENDOR|PENDING|APPROVED|REJECTED|SUSPENDED
  driver_status TEXT NOT NULL DEFAULT 'NOT_DRIVER',    -- only meaningful for role='DRIVER': PENDING|APPROVED|REJECTED|SUSPENDED
  is_verified   INTEGER NOT NULL DEFAULT 0,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT,
  updated_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_email   ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);

CREATE TABLE IF NOT EXISTS vendor_profiles (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  business_name       TEXT,
  business_description TEXT,
  business_address    TEXT,
  business_category   TEXT,
  legal_permit        TEXT,
  legal_permit_status TEXT NOT NULL DEFAULT 'Pending Verification',
  approval_status     TEXT NOT NULL DEFAULT 'pending',  -- pending|approved|rejected|suspended
  rejection_feedback  TEXT,
  approval_date       TEXT,
  rating              DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  reviews_count       INTEGER NOT NULL DEFAULT 0,
  commission_rate     DOUBLE PRECISION NOT NULL DEFAULT 0.10,
  bank_name           TEXT,
  bank_routing        TEXT,
  bank_account        TEXT,
  mobile_money_provider TEXT,
  mobile_money_number TEXT,
  hours_mon_fri       TEXT,
  hours_sat           TEXT,
  hours_sun           TEXT,
  pickup_lat          DOUBLE PRECISION,
  pickup_lng          DOUBLE PRECISION
);

-- Drivers are a fully separate account type (role='DRIVER' on users), not a
-- mode switch on a Customer/Vendor account. Mirrors vendor_profiles' shape.
CREATE TABLE IF NOT EXISTS driver_profiles (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  vehicle_type        TEXT,                                   -- bike|motorcycle|car|van
  license_plate       TEXT,
  license_number      TEXT,
  id_document         TEXT,
  approval_status     TEXT NOT NULL DEFAULT 'pending',         -- pending|approved|rejected|suspended
  rejection_feedback  TEXT,
  approval_date       TEXT,
  rating              DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  total_deliveries    INTEGER NOT NULL DEFAULT 0,
  commission_rate     DOUBLE PRECISION NOT NULL DEFAULT 0.10,
  bank_name           TEXT,
  bank_routing        TEXT,
  bank_account        TEXT,
  is_online           INTEGER NOT NULL DEFAULT 0,
  current_lat         DOUBLE PRECISION,
  current_lng         DOUBLE PRECISION,
  last_location_update BIGINT
);

CREATE TABLE IF NOT EXISTS categories (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL UNIQUE,
  slug      TEXT NOT NULL UNIQUE,
  icon      TEXT NOT NULL DEFAULT 'tag',
  count     INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT
);

-- Many-to-many: a business can operate in several categories at once.
CREATE TABLE IF NOT EXISTS vendor_categories (
  vendor_profile_id TEXT NOT NULL REFERENCES vendor_profiles(id) ON DELETE CASCADE,
  category_id       TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (vendor_profile_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_vendor_categories_cat ON vendor_categories(category_id);

CREATE TABLE IF NOT EXISTS products (
  id                 TEXT PRIMARY KEY,
  vendor_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vendor_name        TEXT,
  category_id        TEXT REFERENCES categories(id),
  category_name      TEXT,
  type               TEXT NOT NULL DEFAULT 'product' CHECK (type IN ('product','service')),
  name               TEXT NOT NULL,
  description        TEXT,
  price              DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (price >= 0),
  discount_pct       INTEGER NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 90),
  pricing_type       TEXT NOT NULL DEFAULT 'fixed' CHECK (pricing_type IN ('fixed','hourly')),
  stock_quantity     INTEGER NOT NULL DEFAULT 0,
  unit               TEXT,
  duration_minutes   INTEGER NOT NULL DEFAULT 0,
  availability_days  TEXT,
  availability_slots TEXT,
  images             TEXT NOT NULL DEFAULT '[]',
  specs              TEXT,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  rating             DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  reviews_count      INTEGER NOT NULL DEFAULT 0,
  is_featured        INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT,
  updated_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_products_vendor   ON products(vendor_id);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_type     ON products(type);

CREATE TABLE IF NOT EXISTS cart_items (
  id         SERIAL PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity   INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  UNIQUE (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id               TEXT PRIMARY KEY,
  order_number     TEXT NOT NULL UNIQUE,
  customer_id      TEXT NOT NULL REFERENCES users(id),
  customer_name    TEXT,
  vendor_id        TEXT NOT NULL REFERENCES users(id),
  vendor_name      TEXT,
  order_status     TEXT NOT NULL DEFAULT 'processing' CHECK (order_status IN ('processing','shipped','delivered','cancelled')),
  payment_status   TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','refunded','failed')),
  payment_method   TEXT NOT NULL DEFAULT 'card',
  payment_reference TEXT,
  subtotal         DOUBLE PRECISION NOT NULL DEFAULT 0,
  tax_amount       DOUBLE PRECISION NOT NULL DEFAULT 0,
  shipping_fee     DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount_amount  DOUBLE PRECISION NOT NULL DEFAULT 0,
  promo_code       TEXT,
  total_amount     DOUBLE PRECISION NOT NULL DEFAULT 0,
  shipping_recipient TEXT,
  shipping_street  TEXT,
  shipping_city    TEXT,
  shipping_state   TEXT,
  shipping_postal  TEXT,
  shipping_phone   TEXT,
  dropoff_lat      DOUBLE PRECISION,
  dropoff_lng      DOUBLE PRECISION,
  created_at       TEXT,
  updated_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_vendor   ON orders(vendor_id);
CREATE INDEX IF NOT EXISTS idx_orders_created  ON orders(created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id         SERIAL PRIMARY KEY,
  order_id   TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT,
  name       TEXT NOT NULL,
  price      DOUBLE PRECISION NOT NULL DEFAULT 0,
  original_price DOUBLE PRECISION,
  quantity   INTEGER NOT NULL DEFAULT 1,
  thumb      TEXT
);

-- Dispatch: one row per order. driver_id is NULL until matched (auto-assign
-- at checkout, or self-claimed from the pending pool if no driver was online).
CREATE TABLE IF NOT EXISTS deliveries (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  driver_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'pending_assignment'
                CHECK (status IN ('pending_assignment','assigned','picked_up','in_transit','delivered','failed','cancelled')),
  pickup_lat    DOUBLE PRECISION,
  pickup_lng    DOUBLE PRECISION,
  dropoff_lat   DOUBLE PRECISION,
  dropoff_lng   DOUBLE PRECISION,
  delivery_fee  DOUBLE PRECISION NOT NULL DEFAULT 0,
  assigned_at   TEXT,
  picked_up_at  TEXT,
  delivered_at  TEXT,
  failure_reason TEXT,
  created_at    TEXT,
  updated_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_deliveries_driver ON deliveries(driver_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_status ON deliveries(status);

CREATE TABLE IF NOT EXISTS bookings (
  id                  TEXT PRIMARY KEY,
  booking_number      TEXT NOT NULL UNIQUE,
  customer_id         TEXT NOT NULL REFERENCES users(id),
  customer_name       TEXT,
  customer_phone      TEXT,
  vendor_id           TEXT NOT NULL REFERENCES users(id),
  vendor_name          TEXT,
  product_id          TEXT,
  service_name        TEXT,
  booking_date        TEXT,
  time_slot           TEXT,
  duration_minutes    INTEGER NOT NULL DEFAULT 60,
  amount              DOUBLE PRECISION NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','declined','cancelled')),
  decline_reason      TEXT,
  special_requirements TEXT,
  payment_status      TEXT NOT NULL DEFAULT 'none' CHECK (payment_status IN ('none','due','paid')),
  created_at          TEXT,
  updated_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_bookings_customer ON bookings(customer_id);
CREATE INDEX IF NOT EXISTS idx_bookings_vendor   ON bookings(vendor_id);

CREATE TABLE IF NOT EXISTS reviews (
  id            TEXT PRIMARY KEY,
  product_id    TEXT REFERENCES products(id) ON DELETE CASCADE,
  vendor_id     TEXT REFERENCES users(id),
  customer_id   TEXT NOT NULL REFERENCES users(id),
  customer_name TEXT,
  rating        INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment       TEXT,
  verified      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  message    TEXT NOT NULL,
  is_read    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,           -- opaque bearer token
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  ip         TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS payments (
  id                   TEXT PRIMARY KEY,
  order_id             TEXT REFERENCES orders(id) ON DELETE SET NULL,
  booking_id           TEXT REFERENCES bookings(id) ON DELETE SET NULL,
  delivery_id          TEXT REFERENCES deliveries(id) ON DELETE SET NULL,
  user_id              TEXT NOT NULL REFERENCES users(id),
  amount               DOUBLE PRECISION NOT NULL DEFAULT 0,
  currency             TEXT NOT NULL DEFAULT 'TZS',
  provider             TEXT NOT NULL DEFAULT 'sandbox',
  status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','refunded')),
  reference            TEXT,
  gateway_transaction_id TEXT,
  metadata             TEXT,
  created_at           TEXT,
  updated_at           TEXT
);

CREATE INDEX IF NOT EXISTS idx_payments_order   ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_user    ON payments(user_id);

-- One row per online (mobile-money) checkout attempt. A multi-vendor cart
-- becomes several orders but a single charge, so the charge lives here and
-- orders point back to it. `id` is also the externalId sent to the gateway.
-- The payer's phone number is kept masked only, and callback_payload never
-- stores the gateway's user/password fields.
CREATE TABLE IF NOT EXISTS payment_intents (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES users(id),
  provider               TEXT NOT NULL,
  channel                TEXT,
  msisdn_masked          TEXT,
  amount                 DOUBLE PRECISION NOT NULL,
  currency               TEXT NOT NULL DEFAULT 'TZS',
  status                 TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  failure_reason         TEXT,
  gateway_transaction_id TEXT,
  gateway_reference      TEXT,
  callback_payload       TEXT,
  expires_at             BIGINT NOT NULL,
  created_at             TEXT,
  updated_at             TEXT
);

CREATE INDEX IF NOT EXISTS idx_payment_intents_user   ON payment_intents(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_intents_status ON payment_intents(status, expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  id         SERIAL PRIMARY KEY,
  identifier TEXT NOT NULL,
  locked_until BIGINT,
  attempted_at BIGINT
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_identifier ON login_attempts(identifier);

-- Generic per-IP, per-endpoint rate limiting (checkout, reviews, catalog browse/search).
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  id         SERIAL PRIMARY KEY,
  identifier TEXT NOT NULL,
  endpoint   TEXT NOT NULL,
  hit_at     BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_lookup ON rate_limit_hits(identifier, endpoint, hit_at);

-- Email OTP verification (registration). code_hash, never the plaintext code.
CREATE TABLE IF NOT EXISTS email_otps (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_otps_user ON email_otps(user_id);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Columns added to tables that already existed before the driver/delivery
-- feature (CREATE TABLE IF NOT EXISTS above only helps brand-new databases;
-- these ADD COLUMN IF NOT EXISTS statements bring existing ones up to date).
ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_status TEXT NOT NULL DEFAULT 'NOT_DRIVER';
ALTER TABLE vendor_profiles ADD COLUMN IF NOT EXISTS pickup_lat DOUBLE PRECISION;
ALTER TABLE vendor_profiles ADD COLUMN IF NOT EXISTS pickup_lng DOUBLE PRECISION;
ALTER TABLE vendor_profiles ADD COLUMN IF NOT EXISTS mobile_money_provider TEXT;
ALTER TABLE vendor_profiles ADD COLUMN IF NOT EXISTS mobile_money_number TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS discount_pct INTEGER NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 90);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS original_price DOUBLE PRECISION;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dropoff_lat DOUBLE PRECISION;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dropoff_lng DOUBLE PRECISION;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS delivery_id TEXT REFERENCES deliveries(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_intent_id TEXT REFERENCES payment_intents(id) ON DELETE SET NULL;
ALTER TABLE payment_intents ADD COLUMN IF NOT EXISTS booking_id TEXT REFERENCES bookings(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_orders_payment_intent ON orders(payment_intent_id);
"""


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def now_ms() -> int:
    return int(datetime.now(timezone.utc).timestamp() * 1000)


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


# ---------------------------------------------------------------------------
# sqlite3-API-compatible wrapper around a psycopg3 connection
# ---------------------------------------------------------------------------

_PLACEHOLDER_RE = re.compile(r"\?")


def _translate(sql: str) -> str:
    """SQLite `?` positional placeholders -> psycopg `%s`. None of this app's
    queries use a literal `?` character outside of a parameter placeholder."""
    return _PLACEHOLDER_RE.sub("%s", sql)


class PgConnection:
    """Wraps a psycopg3 connection so router code written against sqlite3's
    `conn.execute(sql, params).fetchone()/.fetchall()` idiom keeps working
    unchanged against PostgreSQL."""

    def __init__(self, raw: psycopg.Connection):
        self._raw = raw
        raw.row_factory = dict_row

    def execute(self, sql: str, params=()):
        cur = self._raw.cursor()
        cur.execute(_translate(sql), params)
        return cur

    def executemany(self, sql: str, seq_of_params):
        cur = self._raw.cursor()
        cur.executemany(_translate(sql), list(seq_of_params))
        return cur

    def executescript(self, sql: str):
        """Runs a `;`-separated block of DDL. Only used for schema bootstrap.
        It splits on every `;`, so the schema must not contain a semicolon
        anywhere else — not inside a string literal and not inside an SQL
        comment either."""
        cur = self._raw.cursor()
        for statement in sql.split(";"):
            statement = statement.strip()
            if statement:
                cur.execute(statement)
        return cur

    def commit(self) -> None:
        self._raw.commit()

    def rollback(self) -> None:
        self._raw.rollback()

    def close(self) -> None:
        """Closes the underlying raw connection. Only ever called on
        directly-`connect()`-ed instances (startup bootstrap, the test
        harness) — the per-request pooled path (security.get_db) uses the
        pool's own context manager to return the connection instead, and
        never calls this."""
        self._raw.close()


# ---------------------------------------------------------------------------
# Connection pool (one per process; each backend replica gets its own)
# ---------------------------------------------------------------------------

_pool: ConnectionPool | None = None


def _disable_server_side_prepare(conn: psycopg.Connection) -> None:
    """Many managed-Postgres providers (Supabase's Supavisor, PgBouncer, ...)
    put connections through a *transaction-mode* pooler for scale — a given
    app-level connection can be handed a different physical Postgres backend
    connection between transactions. psycopg3's default server-side prepared
    statements (cached per physical connection) silently break under that:
    a statement prepared on one backend connection may not exist on the next
    one the pooler hands back, causing intermittent "prepared statement does
    not exist" errors. Disabling it costs a little query-planning overhead per
    call in exchange for correctness under pooling."""
    conn.prepare_threshold = None


def get_pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        if not settings.database_url:
            raise RuntimeError(
                "DATABASE_URL is not set. This app requires a PostgreSQL "
                "connection string (see .env.example)."
            )
        _pool = ConnectionPool(
            settings.database_url,
            min_size=settings.db_pool_min_size,
            max_size=settings.db_pool_max_size,
            timeout=settings.db_pool_timeout,
            configure=_disable_server_side_prepare,
            open=True,
        )
    return _pool


def database_is_reachable(timeout: float = 3.0) -> bool:
    """Health probe: True when a pooled connection can run `SELECT 1` within
    `timeout` seconds. Never raises — a missing DATABASE_URL, an unreachable
    host and an exhausted pool all simply report False."""
    try:
        with get_pool().connection(timeout=timeout) as raw:
            raw.execute("SELECT 1")
        return True
    except Exception:
        return False


def connect() -> PgConnection:
    """A single direct (non-pooled) connection — used for one-off startup
    work (schema bootstrap, seeding, the test harness), not per-request."""
    if not settings.database_url:
        raise RuntimeError(
            "DATABASE_URL is not set. This app requires a PostgreSQL "
            "connection string (see .env.example)."
        )
    raw = psycopg.connect(settings.database_url, autocommit=False)
    _disable_server_side_prepare(raw)
    return PgConnection(raw)


def init_db(conn: PgConnection) -> None:
    conn.executescript(SCHEMA)
    conn.commit()


def row_to_dict(row: dict | None) -> dict | None:
    return dict(row) if row is not None else None


def discounted_price(price: float, discount_pct: int | None) -> float:
    """The price after a vendor-set listing discount (0 when there is none).
    Discounts are set directly on the product by its vendor — see
    ProductIn.discount_pct — there is no customer-facing promo code."""
    if not discount_pct:
        return round(price, 2)
    return round(price * (1 - discount_pct / 100), 2)


def find_nearest_available_driver(conn: PgConnection, pickup_lat: float | None, pickup_lng: float | None) -> str | None:
    """Nearest online, approved, currently-idle driver to a pickup point, by
    plain haversine distance (no PostGIS needed at this scale — see the
    delivery-platform plan). Returns a user id, or None if no pickup
    coordinates were given or no driver currently qualifies."""
    if pickup_lat is None or pickup_lng is None:
        return None
    row = conn.execute(
        """SELECT u.id AS driver_id
           FROM driver_profiles dp
           JOIN users u ON u.id = dp.user_id
           WHERE dp.approval_status = 'approved'
             AND dp.is_online = 1
             AND u.driver_status = 'APPROVED'
             AND u.is_active = 1
             AND dp.current_lat IS NOT NULL AND dp.current_lng IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM deliveries d
               WHERE d.driver_id = u.id AND d.status IN ('assigned','picked_up','in_transit')
             )
           ORDER BY (
             6371 * acos(
               LEAST(1.0, GREATEST(-1.0,
                 cos(radians(?)) * cos(radians(dp.current_lat)) *
                 cos(radians(dp.current_lng) - radians(?)) +
                 sin(radians(?)) * sin(radians(dp.current_lat))
               ))
             )
           ) ASC
           LIMIT 1""",
        (pickup_lat, pickup_lng, pickup_lat),
    ).fetchone()
    return row["driver_id"] if row else None


def vendor_category_names(conn: PgConnection, vendor_profile_id: str | None) -> list[str]:
    """Category names for a vendor profile (ordered, from the join table)."""
    if not vendor_profile_id:
        return []
    rows = conn.execute(
        """SELECT c.name FROM vendor_categories vc
           JOIN categories c ON c.id = vc.category_id
           WHERE vc.vendor_profile_id = ? ORDER BY vc.category_id""",
        (vendor_profile_id,),
    ).fetchall()
    return [r["name"] for r in rows]


def vendor_category_ids(conn: PgConnection, vendor_profile_id: str | None) -> list[str]:
    """Category IDs for a vendor profile (ordered, from the join table)."""
    if not vendor_profile_id:
        return []
    rows = conn.execute(
        """SELECT c.id FROM vendor_categories vc
           JOIN categories c ON c.id = vc.category_id
           WHERE vc.vendor_profile_id = ? ORDER BY vc.category_id""",
        (vendor_profile_id,),
    ).fetchall()
    return [r["id"] for r in rows]


def backfill_vendor_categories(conn: PgConnection) -> None:
    """Link any pre-existing single `business_category` value into the join
    table. Idempotent; runs on every startup so old databases stay consistent."""
    rows = conn.execute(
        """SELECT vp.id, vp.business_category FROM vendor_profiles vp
           WHERE vp.business_category IS NOT NULL AND vp.business_category != ''"""
    ).fetchall()
    for r in rows:
        cat = conn.execute("SELECT id FROM categories WHERE name = ?", (r["business_category"],)).fetchone()
        if cat is not None:
            conn.execute(
                "INSERT INTO vendor_categories (vendor_profile_id, category_id) VALUES (?,?) "
                "ON CONFLICT DO NOTHING",
                (r["id"], cat["id"]),
            )
    conn.commit()


# ---------------------------------------------------------------------------
# Seed (demo data — isolated and clearly labelled)
# ---------------------------------------------------------------------------

def _hash_password(password: str, salt_hex: str) -> str:
    import hashlib
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 150000, dklen=32
    ).hex()


def seed(conn: PgConnection) -> None:
    """Insert demo records only when the DB is empty. Kept as dev/seed data."""
    cur = conn.execute("SELECT COUNT(*) AS c FROM users")
    if cur.fetchone()["c"] > 0:
        return

    now = utcnow_iso()

    def user(uid, username, email, role, pwd, first, last, phone, address, city,
             state, country, postal, vendor_status, verified, mode="CUSTOMER",
             google_id=None, profile_image=""):
        salt = "5e4b14f4db0fca2f89fbd488819ce346"  # fixed salts so demo creds are stable across reseeds
        if uid == "usr-2":
            salt = "8b6037733d4b6bd316538c8485ced732"
        elif uid == "usr-3":
            salt = "e563b0d22ab6b4d29152cd0f1e465801"
        elif uid == "usr-4":
            salt = "fd9624b9421dc2ccd92525f1d87d9d1c"
        return {
            "id": uid, "username": username, "email": email, "role": role,
            "password_salt": salt, "password_hash": _hash_password(pwd, salt),
            "auth_provider": "GOOGLE" if google_id else "LOCAL", "google_id": google_id,
            "profile_image": profile_image, "first_name": first, "last_name": last,
            "phone": phone, "address": address, "city": city, "state": state,
            "country": country, "postal_code": postal, "current_mode": mode,
            "vendor_status": vendor_status, "is_verified": 1 if verified else 0,
            "is_active": 1, "created_at": now, "updated_at": now,
        }

    users = [
        user("usr-1", "elena_vance", "elena@example.com", "USER", "Elena@Agiza2026",
             "Elena", "Vance", "+255 712 345 678", "742 Evergreen Terrace",
             "Springfield", "OR", "USA", "97477", "NOT_VENDOR", True),
        user("usr-2", "apex_motors", "contact@apextech.com", "USER", "Apex@Agiza2026",
             "David", "Miller", "+255 713 456 789", "100 Industrial Parkway",
             "Seattle", "WA", "USA", "98101", "APPROVED", True, mode="VENDOR"),
        user("usr-3", "zenith_spa", "hello@zenithwellness.com", "USER", "Zenith@Agiza2026",
             "Sophia", "Laurent", "+255 714 567 890", "220 Grand Avenue, Suite 4B",
             "Portland", "OR", "USA", "97201", "PENDING", True),
        user("usr-4", "Admin/Gatxn", "admin@marketplace.com", "ADMIN", "Admin@123",
             "Gatxn", "Sterling", "+255 715 678 901", "Marketplace HQ, 100 Innovation Way",
             "San Francisco", "CA", "USA", "94105", "NOT_VENDOR", True),
    ]
    for u in users:
        conn.execute(
            """INSERT INTO users (id, username, email, role, password_salt, password_hash,
               auth_provider, google_id, profile_image, first_name, last_name, phone,
               address, city, state, country, postal_code, current_mode, vendor_status,
               is_verified, is_active, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (u["id"], u["username"], u["email"], u["role"], u["password_salt"], u["password_hash"],
             u["auth_provider"], u["google_id"], u["profile_image"], u["first_name"], u["last_name"],
             u["phone"], u["address"], u["city"], u["state"], u["country"], u["postal_code"],
             u["current_mode"], u["vendor_status"], u["is_verified"], u["is_active"],
             u["created_at"], u["updated_at"]),
        )

    profiles = [
        ("vp-1", "usr-2", "Apex Tech & EV Solutions",
         "Premier certified electric vehicle diagnostics, audio upgrades, and smart drone engineering equipment.",
         "100 Industrial Parkway, Seattle, WA 98101", "Tech & Electronics",
         "LIC-WA-2026-89412", "Verified", "approved", "2026-01-12T14:30:00Z", 4.9, 128,
         "Chase Commercial", "•••• 4412", "•••• 9821", "08:00 AM - 06:00 PM", "09:00 AM - 03:00 PM", "Closed"),
        ("vp-2", "usr-3", "Zenith Wellness & Holistic Spa",
         "Certified aromatherapeutic restoration, acupuncture, and sports massage therapy.",
         "220 Grand Avenue, Suite 4B, Portland, OR", "Health & Beauty",
         "PERMIT-OR-90822-SPA.pdf", "Pending Verification", "pending", None, 4.8, 34,
         "Wells Fargo", "•••• 1290", "•••• 5543", "09:00 AM - 07:00 PM", "10:00 AM - 06:00 PM", None),
    ]
    for p in profiles:
        conn.execute(
            """INSERT INTO vendor_profiles (id, user_id, business_name, business_description,
               business_address, business_category, legal_permit, legal_permit_status,
               approval_status, approval_date, rating, reviews_count, bank_name,
               bank_routing, bank_account, hours_mon_fri, hours_sat, hours_sun)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", p)

    categories = [
        ("cat-1", "All Categories", "all", "grid"),
        ("cat-2", "Tech & Electronics", "electronics", "cpu"),
        ("cat-3", "Home Repairs & Craft", "home-repairs", "tool"),
        ("cat-4", "Health & Beauty", "health-beauty", "heart"),
        ("cat-5", "Fitness & Coaching", "fitness", "activity"),
        ("cat-6", "Fashion & Apparel", "fashion", "shopping-bag"),
    ]
    conn.executemany(
        "INSERT INTO categories (id, name, slug, icon) VALUES (?,?,?,?)", categories)

    products = [
        ("prod-1", "usr-2", "Apex Tech & EV Solutions", "cat-2", "Tech & Electronics", "product",
         "UltraCore Pro ANC Wireless Headphones",
         "Studio-grade active noise cancellation headphones featuring 40mm beryllium drivers, 50-hour battery life, and spatial audio precision.",
         649974, "fixed", 42, "pieces", 0, None, None,
         ["https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1484704849700-f032a568e944?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1546435770-a3e426bf472b?w=800&auto=format&fit=crop&q=80"],
         {"Battery Life": "50 Hours ANC ON", "Connectivity": "Bluetooth 5.3 + 3.5mm Aux",
          "Noise Cancellation": "Hybrid ANC (-42dB)", "Weight": "240g", "Warranty": "2 Years Replacement"},
         4.9, 48, 1),
        ("prod-2", "usr-2", "Apex Tech & EV Solutions", "cat-2", "Tech & Electronics", "service",
         "EV Diagnostic & Smart Inverter Tuning",
         "Comprehensive diagnostic scan of vehicle battery health, inverter thermal tuning, and smart dashboard telemetry calibration by master technicians.",
         468000, "hourly", 99, "sessions", 90,
         ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
         ["09:00 AM", "11:00 AM", "02:00 PM", "04:00 PM"],
         ["https://images.unsplash.com/photo-1563720223185-11003d516935?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1517524008697-84bbe3c3fd98?w=800&auto=format&fit=crop&q=80"],
         {"Duration": "90 Minutes", "Technician Certification": "ASE Certified Master Tech",
          "Location": "On-Site Garage or Workshop", "Includes": "Full PDF Battery Health & Calibration Report"},
         5.0, 32, 1),
        ("prod-3", "usr-3", "Zenith Wellness & Holistic Spa", "cat-4", "Health & Beauty", "service",
         "Deep Tissue Botanical Aromatherapy Session",
         "Restorative bodywork combining organic botanical essential oils, hot volcanic stones, and targeted muscle tension relief techniques.",
         312000, "fixed", 99, "sessions", 60,
         ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
         ["10:00 AM", "11:30 AM", "01:30 PM", "03:30 PM", "05:00 PM"],
         ["https://images.unsplash.com/photo-1540555700478-4be289fbecef?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1544161515-4ab6ce6db874?w=800&auto=format&fit=crop&q=80"],
         {"Duration": "60 Minutes", "Includes": "Custom Herb Blending + Scalp Massage",
          "Therapist": "Licensed Massage Practitioner (LMT)"}, 4.8, 24, 1),
        ("prod-4", "usr-2", "Apex Tech & EV Solutions", "cat-2", "Tech & Electronics", "product",
         "QuantumLens 4K HDR Gimbal Action Camera",
         "Rugged waterproof 4K/120fps pocket action camera with 6-axis mechanical gimbal stabilization and AI horizon lock.",
         907400, "fixed", 18, "pieces", 0, None, None,
         ["https://images.unsplash.com/photo-1526170375885-4d8ecf77b99f?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1516035069371-29a1b244cc32?w=800&auto=format&fit=crop&q=80"],
         {"Video Resolution": "4K @ 120fps / 1080p @ 240fps", "Waterproofing": "16m Submersible without housing",
          "Sensor": "1/1.3-inch CMOS Sensor", "Battery": "180 Minutes continuous recording"}, 4.7, 19, 0),
        ("prod-5", "usr-2", "Apex Tech & EV Solutions", "cat-3", "Home Repairs & Craft", "service",
         "Smart Home Automation & Mesh Network Setup",
         "Professional installation and secure configuration of IoT mesh nodes, smart lighting hubs, smart locks, and central home server integration.",
         572000, "fixed", 50, "appointments", 120,
         ["Monday", "Wednesday", "Friday", "Saturday"],
         ["09:00 AM", "01:00 PM", "04:00 PM"],
         ["https://images.unsplash.com/photo-1558002038-1055907df827?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1513694203232-719a280e022f?w=800&auto=format&fit=crop&q=80"],
         {"Duration": "120 Minutes", "Scope": "Up to 24 smart nodes configured",
          "Security": "WPA3 Enterprise + VLAN segmentation"}, 4.9, 41, 1),
        ("prod-6", "usr-3", "Zenith Wellness & Holistic Spa", "cat-5", "Fitness & Coaching", "service",
         "Private Athletic Biomechanics & Conditioning",
         "One-on-one kinematic movement assessment, injury prevention protocol, and customized functional power training session.",
         247000, "hourly", 99, "sessions", 60,
         ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
         ["07:00 AM", "08:30 AM", "12:00 PM", "05:30 PM"],
         ["https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1517838277536-f5f99be501cd?w=800&auto=format&fit=crop&q=80"],
         {"Coach": "CSCS Certified Strength Coach", "Duration": "60 Minutes",
          "Includes": "Custom Periodization App Access"}, 4.9, 15, 0),
        ("prod-7", "usr-2", "Apex Tech & EV Solutions", "cat-6", "Fashion & Apparel", "product",
         "AeroShield Graphene All-Weather Modular Jacket",
         "Thermal-regulating waterproof jacket crafted with carbon graphene weave, magnetic quick-access pockets, and stowable hood.",
         492700, "fixed", 8, "pieces", 0, None, None,
         ["https://images.unsplash.com/photo-1551028719-00167b16eac5?w=800&auto=format&fit=crop&q=80",
          "https://images.unsplash.com/photo-1544441893-675973e31985?w=800&auto=format&fit=crop&q=80"],
         {"Material": "Graphene-infused Recycled Ripstop Nylon", "Waterproof Rating": "20,000mm Hydrostatic Head",
          "Breathability": "25,000g/m²/24hr", "Fit": "Athletic Modular"}, 4.6, 27, 0),
    ]
    for p in products:
        conn.execute(
            """INSERT INTO products (id, vendor_id, vendor_name, category_id, category_name,
               type, name, description, price, pricing_type, stock_quantity, unit,
               duration_minutes, availability_days, availability_slots, images, specs,
               rating, reviews_count, is_featured, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            p[:13] + (json.dumps(p[13]), json.dumps(p[14]), json.dumps(p[15]),
                      json.dumps(p[16]) if p[16] else None,
                      p[17], p[18], p[19], now, now))

    reviews = [
        ("rev-1", "prod-1", "usr-2", "usr-1", "Elena Vance", 5,
         "Exceptional noise cancellation and crystal clear audio fidelity. The build quality feels ultra premium!", 1),
        ("rev-2", "prod-2", "usr-2", "usr-1", "Elena Vance", 5,
         "David solved an intermittent battery calibration error in under an hour. Outstanding diagnostic telemetry report!", 1),
        ("rev-3", "prod-3", "usr-3", "usr-1", "Elena Vance", 5,
         "Pure bliss. The aromatherapy blend was tailored specifically for muscle tightness. Booking another session next week!", 1),
    ]
    for r in reviews:
        conn.execute(
            """INSERT INTO reviews (id, product_id, vendor_id, customer_id, customer_name,
               rating, comment, verified, created_at) VALUES (?,?,?,?,?,?,?,?,?)""",
            r + (now,))

    bookings = [
        ("bk-89421", "BK-89421", "usr-1", "Elena Vance", "+255 712 345 678",
         "usr-2", "Apex Tech & EV Solutions", "prod-2",
         "EV Diagnostic & Smart Inverter Tuning", "2026-08-20", "11:00 AM", 90, 468000,
         "confirmed", None,
         "Vehicle: 2025 Lucid Air Pure. Focus on regenerative braking inverter telemetry.", "none"),
        ("bk-89422", "BK-89422", "usr-1", "Elena Vance", "+255 712 345 678",
         "usr-3", "Zenith Wellness & Holistic Spa", "prod-3",
         "Deep Tissue Botanical Aromatherapy Session", "2026-08-22", "01:30 PM", 60, 312000,
         "pending", None, "Requesting eucalyptus & cedarwood organic oils.", "none"),
    ]
    for b in bookings:
        conn.execute(
            """INSERT INTO bookings (id, booking_number, customer_id, customer_name,
               customer_phone, vendor_id, vendor_name, product_id, service_name,
               booking_date, time_slot, duration_minutes, amount, status, decline_reason,
               special_requirements, payment_status, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", b + (now, now))

    # Demo orders (used for history + revenue aggregates).
    orders = [
        ("ord-101", "ORD-77402", "usr-1", "Elena Vance", "usr-2",
         "Apex Tech & EV Solutions", "delivered", "paid", "card", "sandbox-demo-101",
         649974, 32500, 0, 65000, "SAVE10", 617474,
         "Elena Vance", "742 Evergreen Terrace", "Springfield", "OR", "97477", "+255 712 345 678"),
        ("ord-102", "ORD-89104", "usr-1", "Elena Vance", "usr-2",
         "Apex Tech & EV Solutions", "processing", "paid", "wallet", "sandbox-demo-102",
         492700, 24648, 26000, 0, "", 543348,
         "Elena Vance", "742 Evergreen Terrace", "Springfield", "OR", "97477", "+255 712 345 678"),
    ]
    for o in orders:
        conn.execute(
            """INSERT INTO orders (id, order_number, customer_id, customer_name, vendor_id,
               vendor_name, order_status, payment_status, payment_method, payment_reference,
               subtotal, tax_amount, shipping_fee, discount_amount, promo_code, total_amount,
               shipping_recipient, shipping_street, shipping_city, shipping_state,
               shipping_postal, shipping_phone, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            o + (now, now))

    order_items = [
        ("ord-101", "prod-1", "UltraCore Pro ANC Wireless Headphones", 649974, 1,
         "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&auto=format&fit=crop&q=80"),
        ("ord-102", "prod-7", "AeroShield Graphene All-Weather Modular Jacket", 492700, 1,
         "https://images.unsplash.com/photo-1551028719-00167b16eac5?w=800&auto=format&fit=crop&q=80"),
    ]
    for it in order_items:
        conn.execute(
            """INSERT INTO order_items (order_id, product_id, name, price, quantity, thumb)
               VALUES (?,?,?,?,?,?)""", it)

    payments = [
        ("pay-101", "ord-101", None, "usr-1", 617474, "TZS", "sandbox", "paid", "SANDBOX-REF-101", "SANDBOX-TX-101", '{"provider":"sandbox","note":"demo seed"}'),
        ("pay-102", "ord-102", None, "usr-1", 543348, "TZS", "sandbox", "paid", "SANDBOX-REF-102", "SANDBOX-TX-102", '{"provider":"sandbox","note":"demo seed"}'),
    ]
    for p in payments:
        conn.execute(
            """INSERT INTO payments (id, order_id, booking_id, user_id, amount, currency,
               provider, status, reference, gateway_transaction_id, metadata, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""", p + (now, now))

    notifications = [
        ("notif-1", "usr-1", "Order Dispatched", "Your order ORD-89104 is now processing and will ship soon.", 0),
        ("notif-2", "usr-2", "New Booking Request", "Elena Vance requested EV Diagnostic on Aug 20 at 11:00 AM.", 0),
        ("notif-3", "usr-4", "Pending Vendor Application", "Zenith Wellness & Holistic Spa submitted legal permits for review.", 0),
    ]
    for n in notifications:
        conn.execute(
            """INSERT INTO notifications (id, user_id, title, message, is_read, created_at)
               VALUES (?,?,?,?,?,?)""", n + (now,))

    conn.execute("INSERT INTO app_settings (key, value) VALUES ('seed_version', '2')")
    conn.commit()
