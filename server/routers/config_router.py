"""Public, read-only marketplace configuration endpoint.

Mirrors (and replaces) the old static /api/config handler in run.py with
server-authoritative values. Nothing sensitive is exposed.
"""

from fastapi import APIRouter

from ..config import settings

router = APIRouter(prefix="/api", tags=["config"])


@router.get("/config")
def public_config():
    return {
        "appName": settings.app_name,
        "currency": settings.currency,
        "taxRate": settings.tax_rate,
        "freeShippingThreshold": settings.free_shipping_threshold,
        "shippingFee": settings.shipping_fee,
        "googleClientId": settings.google_client_id,
        "paymentProvider": settings.payment_provider,
        "sandboxMode": settings.payment_provider in ("sandbox", "test", "local", ""),
    }
