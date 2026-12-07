"""Authentication: register, login, logout, Google sign-in, profile."""

import logging

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import ValidationError

from ..config import settings
from ..db import PgConnection, new_id, row_to_dict, utcnow_iso
from ..email_service import EmailSendError, send_otp_email, send_password_reset_email
from ..schemas import (
    ForgotPasswordIn,
    GoogleAuthIn,
    LoginIn,
    ProfileUpdateIn,
    RegisterIn,
    ResendOtpIn,
    ResetPasswordIn,
    VerifyOtpIn,
)
from ..security import (
    COOKIE_NAME,
    check_lockout,
    clear_login_failures,
    create_email_otp,
    create_session,
    delete_all_sessions_for_user,
    delete_session,
    get_current_user,
    get_db,
    hash_password,
    public_user_payload,
    record_login_failure,
    verify_email_otp,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])
logger = logging.getLogger("agiza_nyumbani.auth")

GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")


def _set_session_cookie(response: Response, token: str, ttl_seconds: int) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=ttl_seconds,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


def _refresh_last_used(conn: PgConnection, user_id: str) -> None:
    conn.execute("UPDATE users SET updated_at = ? WHERE id = ?", (utcnow_iso(), user_id))
    conn.commit()


@router.post("/register", status_code=201)
def register(body: RegisterIn, conn: PgConnection = Depends(get_db)):
    email = body.email.lower().strip()
    if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    if conn.execute("SELECT 1 FROM users WHERE username = ?", (body.username,)).fetchone():
        raise HTTPException(status_code=409, detail="That username is already taken.")

    salt, pwd_hash = hash_password(body.password)
    user_id = new_id("usr")
    now = utcnow_iso()
    try:
        conn.execute(
            """INSERT INTO users (id, username, email, role, password_salt, password_hash,
               auth_provider, profile_image, first_name, last_name, phone, current_mode,
               vendor_status, is_verified, is_active, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (user_id, body.username, email, "USER", salt, pwd_hash, "LOCAL",
             "", body.first_name, body.last_name, body.phone, "CUSTOMER",
             "NOT_VENDOR", 0, 1, now, now),
        )
    except psycopg.errors.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Could not create account. Please try again.") from exc

    # No session yet — the account only becomes usable once the emailed code
    # is verified (see /verify-otp). If the send itself fails, the account
    # still exists; /resend-otp lets them retry without re-registering.
    code = create_email_otp(conn, user_id)
    try:
        send_otp_email(email, body.first_name, code)
    except EmailSendError as exc:
        logger.warning("Register: failed to send OTP email to %s: %s", email, exc)

    return {"pending_verification": True, "email": email}


@router.post("/verify-otp")
def verify_otp(body: VerifyOtpIn, request: Request, response: Response, conn: PgConnection = Depends(get_db)):
    email = body.email.lower().strip()
    user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is None:
        raise HTTPException(status_code=404, detail="Account not found.")

    if not user["is_verified"]:
        verify_email_otp(conn, user["id"], body.code)  # raises on wrong/expired/exhausted
        conn.execute("UPDATE users SET is_verified = 1, updated_at = ? WHERE id = ?", (utcnow_iso(), user["id"]))
        conn.commit()
        user = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()

    token, expires, ttl = create_session(conn, dict(user), remember=False, request=request)
    _set_session_cookie(response, token, ttl)
    return {"user": public_user_payload(dict(user), conn)}


@router.post("/resend-otp")
def resend_otp(body: ResendOtpIn, conn: PgConnection = Depends(get_db)):
    email = body.email.lower().strip()
    user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is None or user["is_verified"]:
        # Never reveal whether an email is registered/already verified.
        return {"ok": True}

    code = create_email_otp(conn, user["id"])  # raises 429 if resent too recently
    try:
        send_otp_email(email, user["first_name"], code)
    except EmailSendError as exc:
        logger.warning("Resend OTP: failed to send OTP email to %s: %s", email, exc)
        raise HTTPException(status_code=503, detail="Could not send the verification email. Please try again shortly.") from exc
    return {"ok": True}


@router.post("/forgot-password")
def forgot_password(body: ForgotPasswordIn, conn: PgConnection = Depends(get_db)):
    email = body.email.lower().strip()
    user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is not None:
        try:
            code = create_email_otp(conn, user["id"])
            send_password_reset_email(email, user["first_name"], code)
        except HTTPException:
            pass  # resend cooldown already active — do not leak this via the response
        except EmailSendError as exc:
            logger.warning("Forgot password: failed to send reset email to %s: %s", email, exc)
    # Always the same generic response — never reveals whether the email exists.
    return {"ok": True}


@router.post("/reset-password")
def reset_password(body: ResetPasswordIn, conn: PgConnection = Depends(get_db)):
    email = body.email.lower().strip()
    user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is None:
        raise HTTPException(status_code=400, detail="Invalid or expired code.")
    verify_email_otp(conn, user["id"], body.code)  # raises 400/429 on wrong/expired/exhausted

    salt, pwd_hash = hash_password(body.new_password)
    conn.execute("UPDATE users SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?",
                 (salt, pwd_hash, utcnow_iso(), user["id"]))
    conn.commit()
    delete_all_sessions_for_user(conn, user["id"])
    return {"ok": True}


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, conn: PgConnection = Depends(get_db)):
    identifier = body.email_or_username.strip().lower()
    check_lockout(conn, identifier)
    user = conn.execute(
        "SELECT * FROM users WHERE email = ? OR username = ?",
        (identifier, body.email_or_username.strip()),
    ).fetchone()
    if user is None or not user["password_hash"]:
        record_login_failure(conn, identifier)
        raise HTTPException(status_code=401, detail="Invalid email/username or password.")

    if not verify_password(body.password, user["password_salt"], user["password_hash"]):
        record_login_failure(conn, identifier)
        raise HTTPException(status_code=401, detail="Invalid email/username or password.")

    if not user["is_active"]:
        raise HTTPException(status_code=403, detail="This account has been suspended.")

    if not user["is_verified"]:
        raise HTTPException(status_code=403, detail="Please verify your email before signing in.")

    clear_login_failures(conn, identifier)
    token, expires, ttl = create_session(conn, dict(user), remember=body.remember, request=request)
    _set_session_cookie(response, token, ttl)
    return {"user": public_user_payload(dict(user), conn)}


@router.post("/logout")
def logout(request: Request, response: Response, conn: PgConnection = Depends(get_db)):
    token = request.cookies.get(COOKIE_NAME)
    delete_session(conn, token)
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/me")
def me(user: dict = Depends(get_current_user), conn: PgConnection = Depends(get_db)):
    return {"user": public_user_payload(user, conn)}


_google_jwk_client = None


def _google_signing_key(jwt, credential: str):
    """Google's public signing key for this token (matched by its `kid`).
    PyJWKClient downloads Google's JWKS and caches it for an hour."""
    global _google_jwk_client
    if _google_jwk_client is None:
        _google_jwk_client = jwt.PyJWKClient(GOOGLE_JWKS_URL, cache_keys=True, lifespan=3600, timeout=10)
    return _google_jwk_client.get_signing_key_from_jwt(credential)


def _verify_google_id_token(credential: str) -> dict:
    """Verifies a Google Identity Services ID token (an RS256 JWT) with PyJWT:
    signature against Google's published keys, audience = our client id,
    issuer, expiry and a verified email. Failures of the Google component map
    to 503 (not configured, dependency missing, Google unreachable); a bad
    token maps to 401."""
    if not settings.google_client_id:
        raise HTTPException(status_code=503, detail="Google sign-in is not configured on this server.")
    try:
        import jwt  # PyJWT
    except ImportError:
        raise HTTPException(status_code=503, detail="Google sign-in dependency (PyJWT) not installed.")
    try:
        signing_key = _google_signing_key(jwt, credential)
    except jwt.PyJWKClientConnectionError as exc:
        raise HTTPException(status_code=503, detail="Could not reach Google identity service.") from exc
    except (jwt.PyJWKClientError, jwt.InvalidTokenError) as exc:  # unknown key id, malformed token
        raise HTTPException(status_code=401, detail="Invalid Google credential.") from exc
    try:
        payload = jwt.decode(credential, key=signing_key, algorithms=["RS256"],
                             audience=settings.google_client_id, issuer=GOOGLE_ISSUERS)
    except jwt.InvalidTokenError as exc:  # bad signature, expired, wrong audience or issuer
        raise HTTPException(status_code=401, detail="Invalid Google credential.") from exc
    if not payload.get("email_verified", False):
        raise HTTPException(status_code=401, detail="Google email not verified.")
    return payload


@router.post("/google")
def google_auth(body: GoogleAuthIn, request: Request, response: Response,
                conn: PgConnection = Depends(get_db)):
    payload = _verify_google_id_token(body.credential)
    email = payload["email"].lower()
    google_id = str(payload.get("sub"))
    name = payload.get("name", "").split(" ", 1)
    first = name[0] if name else "Google"
    last = name[1] if len(name) > 1 else "User"
    picture = payload.get("picture", "")

    user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is None:
        user_id = new_id("usr")
        username = email.split("@")[0][:40] or "user"
        base = username
        i = 1
        while conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            username = f"{base}{i}"; i += 1
        now = utcnow_iso()
        conn.execute(
            """INSERT INTO users (id, username, email, role, auth_provider, google_id,
               profile_image, first_name, last_name, current_mode, vendor_status,
               is_verified, is_active, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (user_id, username, email, "USER", "GOOGLE", google_id, picture,
             first, last, "CUSTOMER", "NOT_VENDOR", 1, 1, now, now),
        )
        user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    else:
        conn.execute("UPDATE users SET google_id = ?, profile_image = ? WHERE id = ?",
                     (google_id, picture, user["id"]))

    token, expires, ttl = create_session(conn, dict(user), remember=False, request=request)
    _set_session_cookie(response, token, ttl)
    return {"user": public_user_payload(dict(user), conn)}


@router.patch("/profile")
def update_profile(body: ProfileUpdateIn, user: dict = Depends(get_current_user),
                   conn: PgConnection = Depends(get_db)):
    fields = ["first_name", "last_name", "phone", "address", "city", "state",
              "country", "postal_code", "profile_image"]
    updates = {k: (getattr(body, k) if getattr(body, k) is not None else user[k]) for k in fields}
    if body.current_mode in ("CUSTOMER", "VENDOR"):
        updates["current_mode"] = body.current_mode
    else:
        updates["current_mode"] = user["current_mode"]
    updates["updated_at"] = utcnow_iso()

    sets = ", ".join(f"{k} = ?" for k in updates)
    conn.execute(f"UPDATE users SET {sets} WHERE id = ?", (*updates.values(), user["id"]))
    conn.commit()

    updated = row_to_dict(conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone())
    return {"user": public_user_payload(updated, conn)}
