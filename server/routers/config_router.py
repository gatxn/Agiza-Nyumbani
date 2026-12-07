"""Public, read-only marketplace configuration endpoint.

Mirrors (and replaces) the old static /api/config handler in run.py with
server-authoritative values. Nothing sensitive is exposed.
"""

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from ..config import settings
from ..db import database_is_reachable
from ..payments import azampay_missing_settings, public_payment_config

router = APIRouter(prefix="/api", tags=["config"])


@router.get("/health")
def health():
    """Component health for operators and load balancers. The database is
    actually probed (SELECT 1); the external services are reported by their
    configuration only, so this never calls Resend, Google or AzamPay. Returns
    503 when the database is unreachable, 200 otherwise."""
    database_ok = database_is_reachable()
    if settings.payment_provider == "azampay":
        payments = "configured" if not azampay_missing_settings() else "missing credentials"
    else:
        payments = f"{settings.payment_provider} (no real money)"
    body = {
        "status": "ok" if database_ok else "degraded",
        "components": {
            "database": "ok" if database_ok else "unavailable",
            "email": "resend" if settings.resend_api_key else "log only (RESEND_API_KEY not set)",
            "google_sign_in": "configured" if settings.google_client_id else "not configured",
            "payments": payments,
        },
    }
    return JSONResponse(status_code=200 if database_ok else 503, content=body)


@router.get("/config")
def public_config():
    return {
        "appName": settings.app_name,
        "currency": settings.currency,
        "taxRate": settings.tax_rate,
        "freeShippingThreshold": settings.free_shipping_threshold,
        "shippingFee": settings.shipping_fee,
        "googleClientId": settings.google_client_id,
        **public_payment_config(),
    }
