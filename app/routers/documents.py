from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates

from app.dependencies import CurrentUser, DbSession
from app.models.document import DocumentStatus
from app.services import document_service, document_scan, folder_service, ocr_service, preview_service, recent_service, share_service
from app.services.dashboard_stats import build_dashboard_stats
from app.services.document_service import DocumentServiceError
from app.services.extraction_service import process_document

router = APIRouter(tags=["documents"])
templates = Jinja2Templates(directory="app/templates")


def _wants_json(request: Request) -> bool:
    accept = (request.headers.get("accept") or "").lower()
    return "application/json" in accept


def _extract_uploads(form) -> tuple[list, list[str]]:
    """Pull upload parts from multipart form (duck-typed for Starlette UploadFile)."""
    uploads: list = []
    paths: list[str] = []
    for key, value in form.multi_items():
        if key == "relative_paths":
            paths.append(str(value))
            continue
        if key not in {"files", "file"}:
            continue
        filename = getattr(value, "filename", None)
        if not filename:
            continue
        # UploadFile-like object from multipart parser
        if hasattr(value, "read") or hasattr(value, "file"):
            uploads.append(value)
    return uploads, paths


@router.post("/api/documents")
async def upload_document(
    request: Request,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    form = await request.form()
    uploads, paths = _extract_uploads(form)
    while len(paths) < len(uploads):
        paths.append(getattr(uploads[len(paths)], "filename", None) or "upload.bin")

    folder_raw = form.get("folder_id")
    root_folder_id: int | None = None
    if folder_raw not in (None, ""):
        try:
            root_folder_id = int(str(folder_raw))
        except ValueError:
            return _upload_error_response(
                request, db, user, "Invalid folder.", folder_id=None
            )
        if folder_service.get_user_folder(db, user, root_folder_id) is None:
            return _upload_error_response(
                request, db, user, "Folder not found.", folder_id=None
            )

    if not uploads:
        return _upload_error_response(
            request,
            db,
            user,
            "At least one file is required. Only pictures and documents are allowed "
            "(not .app or other app/program files).",
            folder_id=root_folder_id,
        )

    saved_ids: list[int] = []
    errors: list[str] = []

    for index, upload in enumerate(uploads):
        rel = paths[index] if index < len(paths) else (getattr(upload, "filename", None) or "")
        segments = folder_service.normalize_relative_path(rel)
        filename = segments[-1] if segments else (getattr(upload, "filename", None) or "upload.bin")
        folder_parts = segments[:-1] if len(segments) > 1 else []

        try:
            target_folder_id = folder_service.ensure_folder_path(
                db, user, folder_parts, parent_id=root_folder_id
            )
            upload.filename = filename
            document = await document_service.save_upload(
                db, user, upload, folder_id=target_folder_id
            )
            saved_ids.append(document.id)
            background_tasks.add_task(process_document, document.id)
        except DocumentServiceError as exc:
            errors.append(f"{filename}: {exc}")

    if not saved_ids:
        message = "; ".join(errors[:5]) if errors else (
            "No supported files were uploaded. App/program files (like .app, .exe) are blocked."
        )
        return _upload_error_response(request, db, user, message, folder_id=root_folder_id)

    count = len(saved_ids)
    if root_folder_id:
        url = f"/dashboard?uploaded={count}&folder={root_folder_id}"
    else:
        url = f"/dashboard?uploaded={count}"
    if errors:
        url += f"&upload_warnings={quote(f'{len(errors)} file(s) skipped')}"

    if _wants_json(request):
        return JSONResponse(
            {
                "ok": True,
                "uploaded": count,
                "skipped": len(errors),
                "redirect": url,
                "errors": errors[:10],
            }
        )
    return RedirectResponse(url=url, status_code=303)


def _upload_error_response(
    request: Request,
    db: DbSession,
    user,
    error: str,
    folder_id: int | None,
):
    if _wants_json(request):
        return JSONResponse({"ok": False, "error": error}, status_code=400)

    documents = document_service.list_documents(db, user)
    current_folder = None
    if folder_id is not None:
        current_folder = folder_service.get_user_folder(db, user, folder_id)
    return templates.TemplateResponse(
        request,
        "upload.html",
        {
            "title": "Upload",
            "user": user,
            "error": error,
            "success": None,
            "stats": build_dashboard_stats(documents),
            "active_nav": "documents",
            "q": "",
            "current_folder": current_folder,
        },
        status_code=400,
    )


@router.post("/folders/{folder_id}/delete")
async def delete_folder_endpoint(
    folder_id: int,
    db: DbSession,
    user: CurrentUser,
):
    folder = folder_service.get_user_folder(db, user, folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder not found")
    parent_id = folder.parent_id
    folder_service.delete_folder(db, user, folder)
    if parent_id:
        return RedirectResponse(url=f"/dashboard?folder={parent_id}", status_code=303)
    return RedirectResponse(url="/dashboard", status_code=303)


@router.get("/api/documents/status")
async def document_statuses(db: DbSession, user: CurrentUser):
    documents = document_service.list_documents(db, user)
    return {
        "documents": [
            {
                "id": doc.id,
                "status": doc.status,
                "name": doc.original_filename,
                "kind": preview_service.preview_kind(doc),
            }
            for doc in documents
        ]
    }


@router.get("/api/search/suggest")
async def search_suggest(
    db: DbSession,
    user: CurrentUser,
    q: str = "",
    scope: str = "all",
):
    scope_key = scope.lower()
    if scope_key == "shared":
        return {"suggestions": share_service.search_shared_suggestions(db, user, q)}
    if scope_key == "recent":
        return {"suggestions": recent_service.search_recent_suggestions(db, user, q)}
    favorites_only = scope_key == "favorites"
    return {
        "suggestions": document_service.search_suggestions(
            db,
            user,
            q,
            favorites_only=favorites_only,
        )
    }


@router.post("/api/documents/{document_id}/open")
async def record_document_open(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    opened = recent_service.record_document_open(db, user, document_id)
    if opened is None:
        return {"ok": True, "tracked": False}
    return {
        "ok": True,
        "tracked": True,
        "document_id": document_id,
        "opened_at": opened.opened_at.isoformat() if opened.opened_at else None,
    }


@router.post("/documents/{document_id}/favorite")
async def toggle_favorite_document(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.toggle_favorite(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return {
        "ok": True,
        "id": document.id,
        "is_favorite": bool(document.is_favorite),
    }


@router.get("/documents/{document_id}", response_class=HTMLResponse)
async def document_detail(
    request: Request,
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return RedirectResponse(url="/dashboard", status_code=303)
    documents = document_service.list_documents(db, user)
    return templates.TemplateResponse(
        request,
        "document_detail.html",
        {
            "title": document.original_filename,
            "user": user,
            "document": document,
            "stats": build_dashboard_stats(documents),
            "active_nav": "documents" if document.user_id == user.id else "shared",
            "q": "",
        },
    )


@router.get("/documents/{document_id}/view")
async def view_document(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    """Inline file view for images (normalized JPEG) and PDFs."""
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return RedirectResponse(url="/dashboard", status_code=303)
    path = document_service.document_path(document)
    if not path.exists():
        return HTMLResponse("File missing.", status_code=404)

    kind = preview_service.preview_kind(document)
    if kind == "image":
        return preview_service.build_image_response(path)
    if kind == "pdf":
        return preview_service.build_pdf_response(path, document.original_filename)
    return HTMLResponse("Preview not available for this file type.", status_code=400)


@router.get("/documents/{document_id}/preview-html", response_class=HTMLResponse)
async def preview_office_html(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return HTMLResponse("Not found.", status_code=404)
    kind = preview_service.preview_kind(document)
    if kind not in preview_service.TEXT_PREVIEW_KINDS:
        return HTMLResponse("Text preview not available for this file type.", status_code=400)
    path = document_service.document_path(document)
    if not path.exists():
        return HTMLResponse("File missing.", status_code=404)
    return preview_service.build_office_preview_response(path, kind)


@router.post("/documents/{document_id}/scan")
async def scan_document_endpoint(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    try:
        return document_scan.scan_document(document)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/documents/{document_id}/scan-page/{page_number}")
async def scan_page_image(
    document_id: int,
    page_number: int,
    db: DbSession,
    user: CurrentUser,
):
    """Return the page image used for scan overlays (coordinates aligned)."""
    import tempfile
    from pathlib import Path

    import pymupdf

    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    path = document_service.document_path(document)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Stored file is missing")

    kind = preview_service.preview_kind(document)
    if kind == "image":
        if page_number != 1:
            raise HTTPException(status_code=404, detail="Page not found")
        data, _size = ocr_service.prepare_image_jpeg_bytes(str(path))
        return Response(content=data, media_type="image/jpeg")

    if kind != "pdf":
        raise HTTPException(status_code=400, detail="Scan page preview not available")

    with pymupdf.open(str(path)) as pdf:
        if page_number < 1 or page_number > len(pdf):
            raise HTTPException(status_code=404, detail="Page not found")
        page = pdf[page_number - 1]
        native = (page.get_text("text") or "").strip()
        pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
        if len(native) >= 40:
            return Response(content=pix.tobytes("jpeg"), media_type="image/jpeg")

        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            pix.save(str(tmp_path))
            data, _size = ocr_service.prepare_image_jpeg_bytes(str(tmp_path))
            return Response(content=data, media_type="image/jpeg")
        finally:
            tmp_path.unlink(missing_ok=True)


@router.get("/documents/{document_id}/download")
async def download_document(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return RedirectResponse(url="/dashboard", status_code=303)
    path = document_service.document_path(document)
    if not path.exists():
        return RedirectResponse(url=f"/documents/{document_id}", status_code=303)
    return FileResponse(
        path,
        filename=document.original_filename,
        media_type=document.mime_type,
    )


@router.post("/documents/{document_id}/delete")
async def delete_document(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
    next: str | None = Form(None),
):
    document = document_service.get_user_document(db, user, document_id)
    if document is not None:
        document_service.delete_document(db, user, document)
    target = "/dashboard"
    if next and next.startswith("/") and not next.startswith("//"):
        target = next
    return RedirectResponse(url=target, status_code=303)


@router.post("/documents/{document_id}/retry")
async def retry_document(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        return RedirectResponse(url="/dashboard", status_code=303)
    document_service.set_status(db, document.id, DocumentStatus.PENDING, error_message=None)
    background_tasks.add_task(process_document, document.id)
    return RedirectResponse(url="/dashboard", status_code=303)
