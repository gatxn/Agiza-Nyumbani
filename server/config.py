"""
Application configuration.

Locally, secrets can come from a .env file (never committed) — python-dotenv
loads it into the real process environment below. In every real deployment
(Render, Docker, etc.) there is no .env file at all; secrets are injected
directly as process environment variables instead. Every setting is read via
os.getenv() so both paths work identically — nothing here should ever read
from a hand-rolled file parser that only sees a literal .env file, since that
silently ignores anything set the deployment-platform way. Only the public
Google OAuth client ID is ever exposed to the browser. Everything else stays
server-side.
"""

import os
import secrets
from pathlib import Path

try:
    from dotenv import load_dotenv  # type: ignore
except Exception:  # python-dotenv is optional
    load_dotenv = None

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / ".env"

if load_dotenv:
    load_dotenv(ENV_PATH, override=False)


class Settings:
    def __init__(self) -> None:
        # Server / deployment
        self.app_name: str = "Agiza Nyumbani Marketplace"
        self.debug: bool = os.getenv("DEBUG", "1").lower() in ("1", "true", "yes")
        self.host: str = os.getenv("HOST", "0.0.0.0")
        self.port: int = int(os.getenv("PORT", "5500"))

        # Database (PostgreSQL — required). Standard libpq connection string,
        # e.g. postgresql://user:password@host:5432/dbname?sslmode=require.
        # Every managed Postgres host (Neon, Supabase, Render, Fly Postgres,
        # RDS, ...) hands you exactly this env var by convention.
        self.database_url: str = os.getenv("DATABASE_URL", "").strip()

        # Connection pool sizing — tune these for your actual traffic/instance
        # count rather than code changes. min_size keeps warm connections ready
        # (avoids per-request connect latency); max_size caps concurrent DB
        # connections *per backend replica* — keep replicas * max_size safely
        # under your Postgres provider's total connection limit.
        self.db_pool_min_size: int = int(os.getenv("DB_POOL_MIN_SIZE", "2"))
        self.db_pool_max_size: int = int(os.getenv("DB_POOL_MAX_SIZE", "10"))
        # How long a request waits for a free pooled connection before giving
        # up. When the database is unreachable this is what turns into the
        # API's 503 "database unavailable" answer, so keep it short.
        self.db_pool_timeout: float = float(os.getenv("DB_POOL_TIMEOUT", "10"))

        # Sessions
        self.session_ttl_seconds: int = int(os.getenv("SESSION_TTL_SECONDS", "7200"))
        self.remember_ttl_seconds: int = int(os.getenv("REMEMBER_TTL_SECONDS", "604800"))
        self.max_failed_attempts: int = int(os.getenv("MAX_FAILED_ATTEMPTS", "5"))
        self.lockout_seconds: int = int(os.getenv("LOCKOUT_SECONDS", "900"))
        self.rate_limit_checkout_per_minute: int = int(os.getenv("RATE_LIMIT_CHECKOUT_PER_MIN", "10"))
        self.rate_limit_review_per_minute: int = int(os.getenv("RATE_LIMIT_REVIEW_PER_MIN", "5"))
        self.rate_limit_catalog_per_minute: int = int(os.getenv("RATE_LIMIT_CATALOG_PER_MIN", "60"))

        # Secret used to sign the session cookie value (opaque token only; DB is
        # the session store, so this does not need to be kept secret between
        # restarts, but a random value is generated per boot for hygiene).
        self.cookie_secret: str = os.getenv("COOKIE_SECRET", "") or secrets.token_hex(32)
        self.cookie_secure: bool = os.getenv("COOKIE_SECURE", "0").lower() in ("1", "true", "yes")

        # Google OAuth (public client id is the only value that reaches the
        # browser; the secret is only used for the optional server-side code flow).
        self.google_client_id: str = os.getenv("GOOGLE_CLIENT_ID", "").strip()
        self.google_client_secret: str = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()

        # Email OTP verification (registration). Without RESEND_API_KEY set,
        # the code is written to the server log instead of emailed — fine for
        # local dev, never acceptable in production (see email_service.py).
        self.resend_api_key: str = os.getenv("RESEND_API_KEY", "").strip()
        self.resend_from_email: str = os.getenv("RESEND_FROM_EMAIL", "Agiza Nyumbani <onboarding@resend.dev>").strip()
        self.otp_ttl_seconds: int = int(os.getenv("OTP_TTL_SECONDS", "600"))
        self.otp_max_attempts: int = int(os.getenv("OTP_MAX_ATTEMPTS", "5"))
        self.otp_resend_cooldown_seconds: int = int(os.getenv("OTP_RESEND_COOLDOWN_SECONDS", "60"))

        # Payment gateway. Built-in provider "sandbox" requires no credentials
        # and is used for local development. A real provider (e.g. flutterwave,
        # paystack) can be plugged in via server/payments.py once credentials
        # are provided. Never ship real credentials here.
        self.payment_provider: str = os.getenv("PAYMENT_PROVIDER", "sandbox").lower()
        self.payment_public_key: str = os.getenv("PAYMENT_PUBLIC_KEY", "").strip()
        self.payment_secret_key: str = os.getenv("PAYMENT_SECRET_KEY", "").strip()
        self.payment_webhook_secret: str = os.getenv("PAYMENT_WEBHOOK_SECRET", "").strip()

        # AzamPay (PAYMENT_PROVIDER=azampay). AZAMPAY_ENV picks which AzamPay
        # environment is used: "sandbox" (test money, test credentials) or
        # "production" (real money, credentials issued after KYC approval).
        # The two environments use different credentials and different hosts;
        # mixing them is the most common integration mistake, so the base URLs
        # default from AZAMPAY_ENV and can only be overridden explicitly.
        self.azampay_env: str = os.getenv("AZAMPAY_ENV", "sandbox").strip().lower()
        self.azampay_app_name: str = os.getenv("AZAMPAY_APP_NAME", "").strip()
        self.azampay_client_id: str = os.getenv("AZAMPAY_CLIENT_ID", "").strip()
        self.azampay_client_secret: str = os.getenv("AZAMPAY_CLIENT_SECRET", "").strip()
        self.azampay_api_key: str = os.getenv("AZAMPAY_API_KEY", "").strip()  # optional X-API-Key header
        _is_prod = self.azampay_env == "production"
        self.azampay_auth_url: str = os.getenv(
            "AZAMPAY_AUTH_URL",
            "https://authenticator.azampay.co.tz" if _is_prod else "https://authenticator-sandbox.azampay.co.tz",
        ).strip().rstrip("/")
        self.azampay_checkout_url: str = os.getenv(
            "AZAMPAY_CHECKOUT_URL",
            "https://checkout.azampay.co.tz" if _is_prod else "https://sandbox.azampay.co.tz",
        ).strip().rstrip("/")
        # Optional shared secret AzamPay includes in callbacks (the `password`
        # field). A callback is accepted when its RSA signature verifies OR when
        # this is set and matches; with neither, every callback is rejected.
        self.azampay_callback_password: str = os.getenv("AZAMPAY_CALLBACK_PASSWORD", "").strip()
        # AzamPay's docs describe two different signed-data formats. The full
        # one (utilityref+externalreference+transactionstatus+operator) is
        # accepted always; the shorter one (utilityref+externalreference) only
        # when this is explicitly enabled after AzamPay confirms it.
        self.azampay_allow_short_signature: bool = os.getenv("AZAMPAY_ALLOW_SHORT_SIGNATURE", "0").lower() in ("1", "true", "yes")
        # How long an unpaid mobile-money checkout holds its stock before it
        # is expired and the cart is restored.
        self.payment_intent_ttl_minutes: int = int(os.getenv("PAYMENT_INTENT_TTL_MINUTES", "15"))
        # Public https origin of this deployment. AzamPay needs it registered as
        # the callback host; Pesapal sends customers back to it and posts its
        # payment notifications (IPN) to it.
        self.public_base_url: str = os.getenv("PUBLIC_BASE_URL", "").strip().rstrip("/")

        # Pesapal (PAYMENT_PROVIDER=pesapal): hosted checkout for mobile money
        # (M-Pesa, Airtel Money, Mixx by Yas) and cards. PESAPAL_ENV=sandbox
        # uses Pesapal's demo environment, production moves real money.
        self.pesapal_env: str = os.getenv("PESAPAL_ENV", "sandbox").strip().lower()
        self.pesapal_consumer_key: str = os.getenv("PESAPAL_CONSUMER_KEY", "").strip()
        self.pesapal_consumer_secret: str = os.getenv("PESAPAL_CONSUMER_SECRET", "").strip()
        self.pesapal_base_url: str = os.getenv(
            "PESAPAL_BASE_URL",
            "https://pay.pesapal.com/v3" if self.pesapal_env == "production" else "https://cybqa.pesapal.com/pesapalv3",
        ).rstrip("/")
        # Optional: an IPN id registered by hand. Without it the app registers
        # PUBLIC_BASE_URL/api/payments/pesapal/ipn itself on first use.
        self.pesapal_ipn_id: str = os.getenv("PESAPAL_IPN_ID", "").strip()
        # Paying on Pesapal's page takes longer than approving a phone prompt.
        self.pesapal_intent_ttl_minutes: int = int(os.getenv("PESAPAL_INTENT_TTL_MINUTES", "30"))
        # Cash on delivery stays available next to online payment unless disabled.
        self.cash_on_delivery_enabled: bool = os.getenv("CASH_ON_DELIVERY_ENABLED", "1").lower() in ("1", "true", "yes")

        # Shipping & tax (authoritative server-side business rules, TZS).
        self.free_shipping_threshold: float = float(os.getenv("FREE_SHIPPING_THRESHOLD", "500000"))
        self.shipping_fee: float = float(os.getenv("SHIPPING_FEE", "25000"))
        self.tax_rate: float = float(os.getenv("TAX_RATE", "0.05"))
        self.currency: str = "TZS"

        # CORS (dev convenience; tightened in production)
        self.cors_origins: list = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://127.0.0.1:5500,http://localhost:5500").split(",") if o.strip()]


settings = Settings()
