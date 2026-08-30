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
        self.host: str = os.getenv("HOST", "127.0.0.1")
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

        # Sessions
        self.session_ttl_seconds: int = int(os.getenv("SESSION_TTL_SECONDS", "7200"))
        self.remember_ttl_seconds: int = int(os.getenv("REMEMBER_TTL_SECONDS", "604800"))
        self.max_failed_attempts: int = int(os.getenv("MAX_FAILED_ATTEMPTS", "5"))
        self.lockout_seconds: int = int(os.getenv("LOCKOUT_SECONDS", "900"))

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

        # Shipping & tax (authoritative server-side business rules, TZS).
        self.free_shipping_threshold: float = float(os.getenv("FREE_SHIPPING_THRESHOLD", "500000"))
        self.shipping_fee: float = float(os.getenv("SHIPPING_FEE", "25000"))
        self.tax_rate: float = float(os.getenv("TAX_RATE", "0.05"))
        self.currency: str = "TZS"

        # CORS (dev convenience; tightened in production)
        self.cors_origins: list = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://127.0.0.1:5500,http://localhost:5500").split(",") if o.strip()]


settings = Settings()
