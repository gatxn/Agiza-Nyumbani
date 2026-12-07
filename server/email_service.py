"""
Transactional email (registration OTP codes) via Resend's HTTP API.

Mirrors payments.py's shape: a real provider when configured, and a clearly-
labelled non-production fallback when it isn't — here, writing the code to
the server log instead of silently pretending to send it.

Interface (used by the auth and delivery routers):
  send_otp_email(to_email, first_name, code) -> None
  send_password_reset_email(to_email, first_name, code) -> None
Both raise EmailSendError when Resend rejects the request or cannot be
reached; callers decide whether that is fatal for their request.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request

from .config import settings

RESEND_API_URL = "https://api.resend.com/emails"
logger = logging.getLogger("agiza_nyumbani.email")


class EmailSendError(Exception):
    """Raised when a real send to Resend fails."""


def _otp_email_html(first_name: str, code: str) -> str:
    safe_name = (first_name or "there").strip() or "there"
    return f"""
    <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 480px; margin: 0 auto;">
      <h2 style="color: #00A082;">Verify your email</h2>
      <p>Hi {safe_name},</p>
      <p>Your Agiza Nyumbani verification code is:</p>
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; text-align: center; padding: 16px; background: #f5f5f5; border-radius: 12px; margin: 16px 0;">
        {code}
      </div>
      <p style="color: #666; font-size: 13px;">
        This code expires in {settings.otp_ttl_seconds // 60} minutes. If you didn't request this, you can safely ignore this email.
      </p>
    </div>
    """.strip()


def _reset_email_html(first_name: str, code: str) -> str:
    safe_name = (first_name or "there").strip() or "there"
    return f"""
    <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 480px; margin: 0 auto;">
      <h2 style="color: #00A082;">Reset your password</h2>
      <p>Hi {safe_name},</p>
      <p>We received a request to reset your Agiza Nyumbani password. Use this code to continue:</p>
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; text-align: center; padding: 16px; background: #f5f5f5; border-radius: 12px; margin: 16px 0;">
        {code}
      </div>
      <p style="color: #666; font-size: 13px;">
        This code expires in {settings.otp_ttl_seconds // 60} minutes. If you didn't request this, you can safely ignore this email — your password will not change.
      </p>
    </div>
    """.strip()


def _post_to_resend(to_email: str, subject: str, html: str) -> None:
    payload = json.dumps({
        "from": settings.resend_from_email,
        "to": [to_email],
        "subject": subject,
        "html": html,
    }).encode("utf-8")

    req = urllib.request.Request(
        RESEND_API_URL,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {settings.resend_api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            # Cloudflare (in front of Resend's API) blocks Python urllib's
            # default User-Agent as a bot signature — a normal-looking one
            # gets through fine (verified: identical request via curl works).
            "User-Agent": "Mozilla/5.0 (compatible; AgizaNyumbaniServer/1.0)",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status >= 300:
                raise EmailSendError(f"Resend returned status {resp.status}")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise EmailSendError(f"Resend API error {exc.code}: {detail}") from exc
    except Exception as exc:
        raise EmailSendError(f"Could not reach Resend: {exc}") from exc


def send_otp_email(to_email: str, first_name: str, code: str) -> None:
    if not settings.resend_api_key:
        # Dev-only fallback — never reaches this branch once RESEND_API_KEY is set.
        logger.warning("RESEND_API_KEY not set (development mode). OTP for %s: %s", to_email, code)
        return
    _post_to_resend(to_email, "Your Agiza Nyumbani verification code", _otp_email_html(first_name, code))


def send_password_reset_email(to_email: str, first_name: str, code: str) -> None:
    if not settings.resend_api_key:
        logger.warning("RESEND_API_KEY not set (development mode). Password reset code for %s: %s", to_email, code)
        return
    _post_to_resend(to_email, "Reset your Agiza Nyumbani password", _reset_email_html(first_name, code))
