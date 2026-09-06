"""FastAPI application for the Agiza Nyumbani Marketplace.

Serves the existing static SPA (with SPA fallback + dotfile protection) and the
JSON API under /api/*. Replaces run.py's ad-hoc http.server in production.
"""

import logging
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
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
    vendor,
)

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
        bookings, vendor, admin, notifications, delivery,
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

    init_database()
    uvicorn.run("server.main:app", host=settings.host, port=settings.port, reload=False)