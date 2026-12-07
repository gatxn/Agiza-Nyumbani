"""
Server-side security helpers: password hashing, session management,
and FastAPI auth dependencies (authoritative authz — never trusts the client).
"""

import hashlib
import hmac
import secrets
from datetime import datetime, timezone

from fastapi import Depends, HTTPException, Request, status

from .config import settings
from .db import PgConnection, get_pool, new_id, now_ms, row_to_dict, vendor_category_ids, vendor_category_names

PBKDF2_ITERATIONS = 150000
PBKDF2_DIGEST = "sha256"


# ---------------------------------------------------------------------------
# Passwords
# ---------------------------------------------------------------------------

def hash_password(password: str, salt_hex: str | None = None) -> tuple[str, str]:
    salt = salt_hex or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        PBKDF2_DIGEST, password.encode("utf-8"), bytes.fromhex(salt), PBKDF2_ITERATIONS, dklen=32
    )
    return salt, digest.hex()


def verify_password(password: str, salt_hex: str, expected_hash: str) -> bool:
    try:
        _, actual = hash_password(password, salt_hex)
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected_hash)


# ---------------------------------------------------------------------------
# Sessions (DB-backed, HttpOnly cookie stores the opaque token)
# ---------------------------------------------------------------------------

COOKIE_NAME = "agiza_session"


def create_session(conn: PgConnection, user: dict, remember: bool = False, request: Request | None = None) -> str:
    token = secrets.token_urlsafe(48)
    ttl = settings.remember_ttl_seconds if remember else settings.session_ttl_seconds
    now = now_ms()
    expires = now + ttl * 1000
    ip = request.client.host if request and request.client else None
    ua = request.headers.get("user-agent") if request else None
    conn.execute(
        "INSERT INTO sessions (id, user_id, role, expires_at, created_at, ip, user_agent) VALUES (?,?,?,?,?,?,?)",
        (token, user["id"], user["role"], expires, now, ip, ua),
    )
    conn.commit()
    return token, expires, ttl


def get_session_user(conn: PgConnection, token: str | None) -> dict | None:
    if not token:
        return None
    row = conn.execute(
        "SELECT * FROM sessions WHERE id = ? AND expires_at > ?", (token, now_ms())
    ).fetchone()
    if row is None:
        return None
    user = row_to_dict(conn.execute("SELECT * FROM users WHERE id = ?", (row["user_id"],)).fetchone())
    if user is None or not user["is_active"]:
        return None
    return user


def delete_session(conn: PgConnection, token: str | None) -> None:
    if token:
        conn.execute("DELETE FROM sessions WHERE id = ?", (token,))
        conn.commit()


def delete_all_sessions_for_user(conn: PgConnection, user_id: str) -> None:
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    conn.commit()


def sweep_expired_sessions(conn: PgConnection) -> None:
    conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_ms(),))
    conn.commit()


# ---------------------------------------------------------------------------
# Login rate limiting (persisted, not in-memory)
# ---------------------------------------------------------------------------

def check_lockout(conn: PgConnection, identifier: str) -> None:
    row = conn.execute(
        "SELECT locked_until FROM login_attempts WHERE identifier = ? ORDER BY id DESC LIMIT 1",
        (identifier.lower(),),
    ).fetchone()
    if row and row["locked_until"]:
        if row["locked_until"] > now_ms():
            remaining = int((row["locked_until"] - now_ms()) / 1000)
            raise HTTPException(status_code=429, detail=f"Too many attempts. Try again in {remaining}s.")
        conn.execute("DELETE FROM login_attempts WHERE identifier = ?", (identifier.lower(),))
        conn.commit()


def record_login_failure(conn: PgConnection, identifier: str) -> None:
    identifier = identifier.lower()
    now = now_ms()
    conn.execute("INSERT INTO login_attempts (identifier, locked_until, attempted_at) VALUES (?,?,?)",
                 (identifier, 0, now))
    conn.commit()
    row = conn.execute(
        "SELECT COUNT(*) AS c FROM login_attempts WHERE identifier = ? AND attempted_at > ?",
        (identifier, now - 600_000),
    ).fetchone()
    if row["c"] >= settings.max_failed_attempts:
        conn.execute(
            "UPDATE login_attempts SET locked_until = ? WHERE identifier = ?",
            (now + settings.lockout_seconds * 1000, identifier),
        )
        conn.commit()


def clear_login_failures(conn: PgConnection, identifier: str) -> None:
    conn.execute("DELETE FROM login_attempts WHERE identifier = ?", (identifier.lower(),))
    conn.commit()


# ---------------------------------------------------------------------------
# Generic rate limiting (persisted, mirrors the login-lockout pattern above)
# ---------------------------------------------------------------------------

def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def enforce_rate_limit(conn: PgConnection, identifier: str, endpoint: str, limit: int, window_seconds: int = 60) -> None:
    now = now_ms()
    window_start = now - window_seconds * 1000
    count = conn.execute(
        "SELECT COUNT(*) AS c FROM rate_limit_hits WHERE identifier = ? AND endpoint = ? AND hit_at > ?",
        (identifier, endpoint, window_start),
    ).fetchone()["c"]
    if count >= limit:
        raise HTTPException(status_code=429, detail="Too many requests. Please slow down and try again shortly.")
    conn.execute("INSERT INTO rate_limit_hits (identifier, endpoint, hit_at) VALUES (?,?,?)",
                 (identifier, endpoint, now))
    conn.execute("DELETE FROM rate_limit_hits WHERE identifier = ? AND endpoint = ? AND hit_at <= ?",
                 (identifier, endpoint, window_start))
    conn.commit()


def rate_limited(endpoint: str, limit: int, window_seconds: int = 60):
    def _dep(request: Request, conn: PgConnection = Depends(get_db)) -> None:
        enforce_rate_limit(conn, _client_ip(request), endpoint, limit, window_seconds)
    return _dep


# ---------------------------------------------------------------------------
# Email OTP verification (registration)
# ---------------------------------------------------------------------------

def _generate_otp_code() -> str:
    return "".join(str(secrets.randbelow(10)) for _ in range(6))


def _hash_otp(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def create_email_otp(conn: PgConnection, user_id: str) -> str:
    """Generates and stores a fresh OTP for user_id, enforcing the resend
    cooldown against the most recently issued code. Returns the plaintext
    code (the only place it ever exists outside the sender's inbox)."""
    last = conn.execute(
        "SELECT created_at FROM email_otps WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    if last:
        elapsed = (now_ms() - last["created_at"]) / 1000
        if elapsed < settings.otp_resend_cooldown_seconds:
            wait = int(settings.otp_resend_cooldown_seconds - elapsed)
            raise HTTPException(status_code=429, detail=f"Please wait {wait}s before requesting another code.")

    code = _generate_otp_code()
    now = now_ms()
    conn.execute(
        "INSERT INTO email_otps (id, user_id, code_hash, attempts, expires_at, created_at) VALUES (?,?,?,?,?,?)",
        (new_id("otp"), user_id, _hash_otp(code), 0, now + settings.otp_ttl_seconds * 1000, now),
    )
    conn.commit()
    return code


def verify_email_otp(conn: PgConnection, user_id: str, submitted_code: str) -> None:
    """Raises HTTPException on any failure (expired, wrong, exhausted); returns
    normally only when the code is correct and still valid."""
    row = conn.execute(
        "SELECT * FROM email_otps WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=400, detail="No verification code found. Please request a new one.")
    if row["expires_at"] <= now_ms():
        raise HTTPException(status_code=400, detail="This code has expired. Please request a new one.")
    if row["attempts"] >= settings.otp_max_attempts:
        raise HTTPException(status_code=429, detail="Too many incorrect attempts. Please request a new code.")

    if not hmac.compare_digest(_hash_otp((submitted_code or "").strip()), row["code_hash"]):
        conn.execute("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?", (row["id"],))
        conn.commit()
        raise HTTPException(status_code=400, detail="Incorrect code. Please try again.")

    conn.execute("DELETE FROM email_otps WHERE user_id = ?", (user_id,))
    conn.commit()


# ---------------------------------------------------------------------------
# FastAPI dependencies
# ---------------------------------------------------------------------------

def get_db():
    """Checks out a pooled connection for the lifetime of one request. Commits
    on a clean return, rolls back on any exception — important under pooling:
    an unrolled-back transaction would otherwise leak into whichever request
    reuses this same pooled connection next."""
    with get_pool().connection() as raw:
        conn = PgConnection(raw)
        try:
            yield conn
        except Exception:
            conn.rollback()
            raise
        else:
            conn.commit()


def get_current_user(request: Request, conn: PgConnection = Depends(get_db)) -> dict:
    token = request.cookies.get(COOKIE_NAME)
    user = get_session_user(conn, token)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    return user


def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "ADMIN":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return user


def require_approved_vendor(user: dict = Depends(get_current_user)) -> dict:
    if user["vendor_status"] != "APPROVED":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Approved vendor access required")
    return user


def require_vendor_or_admin(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] == "ADMIN":
        return user
    if user["vendor_status"] == "APPROVED":
        return user
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Vendor access required")


def require_driver(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "DRIVER":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Driver access required")
    return user


def require_approved_driver(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "DRIVER" or user["driver_status"] != "APPROVED":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Approved driver access required")
    return user


def vendor_profile_for(conn: PgConnection, user_id: str) -> dict | None:
    row = conn.execute("SELECT * FROM vendor_profiles WHERE user_id = ?", (user_id,)).fetchone()
    if row is None:
        return None
    p = dict(row)
    p["business_categories"] = vendor_category_names(conn, p["id"])
    p["business_category_ids"] = vendor_category_ids(conn, p["id"])
    p["bank_details"] = {
        "bank": p.get("bank_name"),
        "routing": p.get("bank_routing"),
        "account": p.get("bank_account"),
    }
    p["is_approved"] = p.get("approval_status") == "approved"
    return p


def driver_profile_for(conn: PgConnection, user_id: str) -> dict | None:
    row = conn.execute("SELECT * FROM driver_profiles WHERE user_id = ?", (user_id,)).fetchone()
    if row is None:
        return None
    p = dict(row)
    p["bank_details"] = {
        "bank": p.get("bank_name"),
        "routing": p.get("bank_routing"),
        "account": p.get("bank_account"),
    }
    p["is_approved"] = p.get("approval_status") == "approved"
    return p


def public_user_payload(user: dict, conn: PgConnection | None = None) -> dict:
    payload = {
        "id": user["id"],
        "username": user["username"],
        "email": user["email"],
        "role": user["role"],
        "first_name": user["first_name"],
        "last_name": user["last_name"],
        "phone": user["phone"],
        "address": user["address"],
        "city": user["city"],
        "state": user["state"],
        "country": user["country"],
        "postal_code": user["postal_code"],
        "profile_image": user["profile_image"],
        "current_mode": user["current_mode"],
        "vendor_status": user["vendor_status"],
        "driver_status": user["driver_status"],
        "is_verified": bool(user["is_verified"]),
        "created_at": user["created_at"],
    }
    if conn is not None:
        profile = vendor_profile_for(conn, user["id"])
        if profile is not None:
            payload["vendor_profile"] = profile
        driver_profile = driver_profile_for(conn, user["id"])
        if driver_profile is not None:
            payload["driver_profile"] = driver_profile
    return payload


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
