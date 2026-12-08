"""FastAPI application for the Agiza Nyumbani Marketplace.

Serves the existing static SPA (with SPA fallback + dotfile protection) and the
JSON API under /api/*. Replaces run.py's ad-hoc http.server in production.
"""

import logging
import sys
from pathlib import Path
from typing import Callable

import psycopg
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from psycopg_pool import PoolTimeout
from fastapi.routing import APIRoute
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware

from .config import settings
from .db import backfill_vendor_categories, connect, init_db, seed
from .routers import (
    admin,
    auth,
    bookings,
    bootstrap,
    cart,
    catalog,
    checkout,
    config_router,
    delivery,
    notifications,
    orders,
    payments,
    vendor,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("agiza_nyumbani")

PROJECT_DIR = Path(__file__).resolve().parent.parent
INDEX_FILE = PROJECT_DIR / "index.html"
STATIC_DIR = PROJECT_DIR / "static"
IMAGES_DIR = PROJECT_DIR / "images"


def create_app() -> FastAPI:
    app = FastAPI(title=settings.app_name, docs_url="/api/docs", redoc_url="/api/redoc", openapi_url="/api/openapi.json")

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ------------------------------------------------------------------ routers
    for module in (
        config_router, auth, bootstrap, catalog, cart, checkout, orders,
        bookings, vendor, admin, notifications, delivery, payments,
    ):
        app.include_router(module.router)

    # --------------------------------------------------------------- static SPA
    static_app = StaticFiles(directory=str(STATIC_DIR), html=True, check_dir=True)
    images_app = StaticFiles(directory=str(IMAGES_DIR), check_dir=True)

    @app.middleware("http")
    async def security_headers(request: Request, call_next: Callable) -> Response:
        response: Response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        elif request.url.path.startswith("/static/") or request.url.path.startswith("/images/") or request.url.path in ("/", "/index.html"):
            # StaticFiles/FileResponse only send ETag/Last-Modified, no
            # Cache-Control — browsers then apply heuristic freshness and can
            # keep serving a stale CSS/JS/HTML file after an edit with no
            # revalidation at all. Force a conditional-GET check every time.
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.middleware("http")
    async def spa_fallback(request: Request, call_next: Callable) -> Response:
        path = request.url.path
        # Never serve dotfiles or hidden paths (.env, .git, etc.).
        if any(seg.startswith(".") for seg in path.split("/")):
            return Response(status_code=404)
        if path.startswith("/api/") or path.startswith("/static/") or path.startswith("/images/"):
            return await call_next(request)
        # Only the SPA entry point is ever served from outside /static.
        if path == "/" or path == "/index.html":
            return FileResponse(INDEX_FILE)
        # Client-side routes all render the SPA shell.
        return FileResponse(INDEX_FILE)

    # Serve /static assets under /static too (in addition to root-relative).
    app.mount("/static", static_app, name="static")
    # Serve the standalone /images asset folder (hero slideshow photography).
    app.mount("/images", images_app, name="images")

    @app.exception_handler(StarletteHTTPException)
    async def http_exc_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        if request.url.path.startswith("/api/"):
            return JSONResponse(status_code=exc.status_code, content={"detail": str(exc.detail)})
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc.detail)})

    @app.exception_handler(RequestValidationError)
    async def validation_exc_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Pydantic's error list stays available under "errors" for API
        # clients; "detail" becomes one readable sentence for people (the
        # browser shows it in a toast instead of raw JSON).
        errors = jsonable_encoder(exc.errors())
        messages = []
        for err in errors[:3]:
            field = ".".join(str(p) for p in err.get("loc", ()) if p not in ("body", "query", "path"))
            messages.append(f"{field}: {err.get('msg', 'invalid value')}" if field else err.get("msg", "invalid value"))
        detail = "Invalid input — " + "; ".join(messages) if messages else "Invalid input."
        return JSONResponse(status_code=422, content={"detail": detail, "errors": errors})

    @app.exception_handler(psycopg.OperationalError)
    @app.exception_handler(PoolTimeout)
    async def database_unavailable_handler(request: Request, exc: Exception) -> JSONResponse:
        # The database component failed (unreachable host, dropped connection,
        # no free pooled connection in time). Report it as a temporary outage,
        # not as a bug, so clients know retrying later is the right move.
        logger.error("Database unavailable on %s %s: %s", request.method, request.url.path, exc)
        return JSONResponse(status_code=503, headers={"Retry-After": "30"},
                            content={"detail": "The database is temporarily unavailable. Please try again shortly."})

    @app.exception_handler(Exception)
    async def generic_exc_handler(request: Request, exc: Exception) -> JSONResponse:
        if request.url.path.startswith("/api/"):
            logger.exception("Unhandled error on %s %s", request.method, request.url.path)
            return JSONResponse(status_code=500, content={"detail": "Internal server error."})
        raise exc

    return app


app = create_app()


def init_database() -> None:
    """Runs schema bootstrap + seed + backfill once. Guarded by a Postgres
    advisory lock: with multiple backend replicas starting up concurrently
    against the same shared database (the normal case at scale), only one
    replica does this work at a time — the rest block briefly, then find the
    schema/seed already in place (init_db/seed/backfill are all idempotent)."""
    conn = connect()
    try:
        conn.execute("SELECT pg_advisory_lock(727501)").fetchone()
        try:
            init_db(conn)
            seed(conn)
            backfill_vendor_categories(conn)
        finally:
            conn.execute("SELECT pg_advisory_unlock(727501)").fetchone()
            conn.commit()
    finally:
        conn.close()


if __name__ == "__main__":
    import uvicorn

    logger.info("CORS allowed origins: %s", settings.cors_origins)
    if not settings.cookie_secure and not settings.debug:
        logger.warning(
            "COOKIE_SECURE is not enabled while DEBUG=0 — this looks like a production run. "
            "Session cookies will be sent without the Secure flag. Set COOKIE_SECURE=1."
        )

    if settings.payment_provider == "azampay":
        from .payments import azampay_missing_settings

        missing = azampay_missing_settings()
        if missing:
            logger.error("PAYMENT_PROVIDER=azampay but these are missing: %s. Online checkout will refuse "
                         "until they are set.", ", ".join(missing))
        logger.info("Payments: AzamPay (%s environment). Register this callback URL with AzamPay: %s/api/payments/azampay/callback",
                    settings.azampay_env, settings.public_base_url or "https://<your-domain>")
        if not settings.azampay_callback_password:
            logger.info("AZAMPAY_CALLBACK_PASSWORD is not set, so callbacks are verified by RSA signature only.")
    elif settings.payment_provider == "pesapal":
        from .payments import pesapal_ipn_url, pesapal_missing_settings

        missing = pesapal_missing_settings()
        if missing:
            logger.error("PAYMENT_PROVIDER=pesapal but these are missing: %s. Online checkout will refuse "
                         "until they are set.", ", ".join(missing))
        else:
            logger.info("Payments: Pesapal (%s environment). Payment notifications go to %s",
                        settings.pesapal_env, pesapal_ipn_url())
    elif not settings.debug:
        logger.warning(
            "PAYMENT_PROVIDER is %r while DEBUG=0, which looks like a real deployment. In this mode every order "
            "is marked paid instantly and NO real money is collected. Set PAYMENT_PROVIDER=azampay.",
            settings.payment_provider)

    try:
        init_database()
    except (psycopg.OperationalError, RuntimeError) as exc:
        logger.error("Cannot start: the database could not be prepared (%s). Check DATABASE_URL in .env and that "
                     "the Postgres server (e.g. your Supabase project) is running, then start again.", exc)
        sys.exit(1)
    uvicorn.run("server.main:app", host=settings.host, port=settings.port, reload=False)