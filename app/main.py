from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings
from app.database import init_db
from app.routers import auth, documents, pages, shares


# Starlette defaults multipart parts to 1MB; raise so large docs can upload/save.
try:
    from starlette.formparsers import MultiPartParser

    from app.config import multipart_part_limit

    _part_ceil = multipart_part_limit()
    MultiPartParser.max_part_size = _part_ceil
    MultiPartParser.spool_max_size = _part_ceil
except Exception:
    pass


@asynccontextmanager
async def lifespan(_: FastAPI):
    import os

    # Skip slow hoster connectivity probe on every OCR model load.
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    init_db()

    # Preload mobile OCR models so the first image upload is much faster.
    try:
        from app.services.ocr_service import get_ocr

        get_ocr()
    except Exception:
        # App can still start; OCR will retry on first extraction.
        pass

    yield


app = FastAPI(title=settings.app_name, lifespan=lifespan)
templates = Jinja2Templates(directory="app/templates")

static_dir = Path(__file__).resolve().parent / "static"
app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")

app.include_router(auth.router)
app.include_router(pages.router)
app.include_router(documents.router)
app.include_router(shares.router)


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    if exc.status_code == 303 and exc.headers and "Location" in exc.headers:
        return RedirectResponse(url=exc.headers["Location"], status_code=303)

    wants_json = "application/json" in (request.headers.get("accept") or "")
    is_api = request.url.path.startswith("/api/") or request.url.path.endswith(
        ("/scan", "/favorite", "/status", "/share", "/shares", "/comments")
    ) or "/scan-page/" in request.url.path or "/api/" in request.url.path
    if wants_json or is_api:
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail},
        )

    return templates.TemplateResponse(
        request,
        "error.html",
        {"title": "Error", "status_code": exc.status_code, "detail": exc.detail},
        status_code=exc.status_code,
    )
