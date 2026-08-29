"""Authentication: register, login, logout, Google sign-in, profile."""

import json
import urllib.request

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import ValidationError

from ..config import settings
from ..db import PgConnection, new_id, row_to_dict, utcnow_iso
from ..schemas import GoogleAuthIn, LoginIn, ProfileUpdateIn, RegisterIn
from ..security import (
    COOKIE_NAME,
    check_lockout,
    clear_login_failures,
    create_session,
    delete_session,
    get_current_user,
    get_db,
    hash_password,
    public_user_payload,
    record_login_failure,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"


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
def register(body: RegisterIn, request: Request, response: Response, conn: PgConnection = Depends(get_db)):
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
             "NOT_VENDOR", 1, 1, now, now),
        )
    except psycopg.errors.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Could not create account. Please try again.") from exc

    user = row_to_dict(conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())
    token, expires, ttl = create_session(conn, user, remember=False, request=request)
    _set_session_cookie(response, token, ttl)
    return {"user": public_user_payload(user, conn)}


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


def _verify_google_id_token(credential: str) -> dict:
    if not settings.google_client_id:
        raise HTTPException(status_code=503, detail="Google sign-in is not configured on this server.")
    try:
        with urllib.request.urlopen(GOOGLE_JWKS_URL, timeout=10) as resp:
            jwks = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not reach Google identity service.") from exc
    try:
        import jwt  # PyJWT
    except ImportError:
        raise HTTPException(status_code=503, detail="Google sign-in dependency (PyJWT) not installed.")
    try:
        header = jwt.get_unverified_header(credential)
        kid = header.get("kid")
        key = next((k for k in jwks.get("keys", []) if k.get("kid") == kid), None)
        if not key:
            raise HTTPException(status_code=401, detail="Invalid Google credential.")
        payload = jwt.decode(credential, key=key, algorithms=["RS256"],
                             audience=settings.google_client_id)
        if payload.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
            raise HTTPException(status_code=401, detail="Invalid Google issuer.")
        if not payload.get("email_verified", False):
            raise HTTPException(status_code=401, detail="Google email not verified.")
        return payload
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="Invalid Google credential.") from exc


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
