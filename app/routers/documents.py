from urllib.parse import quote
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates

from app.config import multipart_part_limit, settings
from app.dependencies import CurrentUser, DbSession, create_local_edit_token, decode_local_edit_token
from app.models.document import DocumentStatus
from app.models.user import User
from app.services import document_service, document_scan, editor_service, folder_service, ocr_service, preview_service, recent_service, share_service
from app.services.docx_render import try_render_docx_to_pdf
from app.services.xlsx_render import invalidate_xlsx_preview_cache, try_render_xlsx_to_pdf
from app.services.pptx_render import try_render_pptx_to_pdf
from app.services import docx_word_edit
from app.services import xlsx_excel_edit
from app.services import pptx_powerpoint_edit
from app.services import pdf_word_edit
from app.services.dashboard_stats import build_dashboard_stats, format_bytes
from app.services.document_service import DocumentServiceError, EDITABLE_EXTS
from app.services.editor_service import EditorServiceError
from app.services.extraction_service import process_document

router = APIRouter(tags=["documents"])
templates = Jinja2Templates(directory="app/templates")


def _wants_json(request: Request) -> bool:
    accept = (request.headers.get("accept") or "").lower()
    return "application/json" in accept


def _file_path_for_preview(db, user, document, version_id: int | None):
    if not version_id:
        return document_service.document_path(document)
    pair = document_service.get_document_version(db, user, document.id, version_id)
    if pair is None:
        return None
    _doc, version = pair
    return document_service.version_path(document, version)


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
    form = await request.form(max_part_size=multipart_part_limit())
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
    next: str | None = Form(None),
):
    folder = folder_service.get_user_folder(db, user, folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder not found")
    parent_id = folder.parent_id
    folder_service.soft_delete_folder(db, user, folder)
    if next and next.startswith("/") and not next.startswith("//"):
        return RedirectResponse(url=next, status_code=303)
    if parent_id:
        return RedirectResponse(url=f"/dashboard?folder={parent_id}", status_code=303)
    return RedirectResponse(url="/dashboard", status_code=303)


@router.post("/folders/{folder_id}/purge")
async def purge_folder_endpoint(
    folder_id: int,
    db: DbSession,
    user: CurrentUser,
    next: str | None = Form(None),
):
    folder = folder_service.get_user_folder(db, user, folder_id, include_trashed=True)
    if folder is None or folder.deleted_at is None:
        raise HTTPException(status_code=404, detail="Folder not found in Trash")
    folder_service.delete_folder(db, user, folder)
    target = "/trash"
    if next and next.startswith("/") and not next.startswith("//"):
        target = next
    return RedirectResponse(url=target, status_code=303)


@router.post("/folders/{folder_id}/restore")
async def restore_folder_endpoint(
    folder_id: int,
    db: DbSession,
    user: CurrentUser,
    next: str | None = Form(None),
):
    folder = folder_service.get_user_folder(db, user, folder_id, include_trashed=True)
    if folder is None or folder.deleted_at is None:
        raise HTTPException(status_code=404, detail="Folder not found in Trash")
    folder_service.restore_folder(db, user, folder)
    target = "/trash"
    if next and next.startswith("/") and not next.startswith("//"):
        target = next
    return RedirectResponse(url=target, status_code=303)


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
    type: str = "all",
    folder: int | None = None,
):
    scope_key = scope.lower()
    type_key = type
    if scope_key == "shared":
        return {
            "suggestions": share_service.search_shared_suggestions(
                db, user, q, type_filter=type_key
            )
        }
    if scope_key == "recent":
        return {
            "suggestions": recent_service.search_recent_suggestions(
                db, user, q, type_filter=type_key
            )
        }
    if scope_key == "trash":
        return {
            "suggestions": document_service.search_trash_suggestions(db, user, q)
        }
    favorites_only = scope_key == "favorites"
    return {
        "suggestions": document_service.search_suggestions(
            db,
            user,
            q,
            favorites_only=favorites_only,
            type_filter=type_key,
            folder_id=folder if scope_key == "all" else None,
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
    version_id: int | None = None,
):
    """Inline file view for images (normalized JPEG) and PDFs."""
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return RedirectResponse(url="/dashboard", status_code=303)
    path = _file_path_for_preview(db, user, document, version_id)
    if path is None or not path.exists():
        return HTMLResponse("File missing.", status_code=404)

    kind = preview_service.preview_kind(document)
    if kind == "image":
        return preview_service.build_image_response(path)
    if kind == "pdf":
        return preview_service.build_pdf_response(path, document.original_filename)
    if kind == "video":
        return preview_service.build_video_response(path, document.original_filename)
    return HTMLResponse("Preview not available for this file type.", status_code=400)


@router.get("/documents/{document_id}/preview-html", response_class=HTMLResponse)
async def preview_office_html(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
    version_id: int | None = None,
):
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return HTMLResponse("Not found.", status_code=404)
    kind = preview_service.preview_kind(document)
    if kind not in preview_service.TEXT_PREVIEW_KINDS:
        return HTMLResponse("Text preview not available for this file type.", status_code=400)
    path = _file_path_for_preview(db, user, document, version_id)
    if path is None or not path.exists():
        return HTMLResponse("File missing.", status_code=404)

    version_q = f"&version_id={int(version_id)}" if version_id else ""

    def _pdf_iframe(note: str, title: str, pdf_path: Path) -> HTMLResponse:
        wrapped = (
            "<style>"
            ".docx-exact-wrap{display:flex;flex-direction:column;gap:.55rem;min-height:calc(100vh - 280px);}"
            ".docx-exact-note{margin:0;font:12px/1.4 DM Sans,Segoe UI,sans-serif;color:#475569;}"
            ".docx-exact-frame{flex:1 1 auto;width:100%;min-height:calc(100vh - 300px);"
            "border:1px solid #e2e8f0;border-radius:8px;background:#fff;}"
            "</style>"
            "<div class='docx-exact-wrap'>"
            f"<p class='docx-exact-note'>{note}</p>"
            f"<iframe class='docx-exact-frame preview-frame' title='{title}' "
            f"src='/documents/{document_id}/preview-pdf?t={int(pdf_path.stat().st_mtime)}{version_q}'></iframe>"
            "</div>"
        )
        return HTMLResponse(content=wrapped)

    if kind == "docx":
        pdf_path = try_render_docx_to_pdf(path, timeout_sec=20)
        if pdf_path is not None and pdf_path.exists():
            return _pdf_iframe(
                "Exact Word preview (PDF)",
                "Word preview",
                pdf_path,
            )

    if kind == "xlsx":
        return HTMLResponse(content=preview_service.xlsx_preview_html(path))

    if kind == "pptx":
        pdf_path = try_render_pptx_to_pdf(path, timeout_sec=20)
        if pdf_path is not None and pdf_path.exists():
            return _pdf_iframe(
                "Exact PowerPoint preview (PDF)",
                "PowerPoint preview",
                pdf_path,
            )

    indexed_text = None
    if kind == "docx":
        indexed_text = "\n".join(
            (page.content or "").strip()
            for page in (document.pages or [])
            if (page.content or "").strip()
        ).strip() or None
    return preview_service.build_office_preview_response(
        path, kind, indexed_text=indexed_text
    )


@router.get("/documents/{document_id}/preview-pdf")
async def preview_office_pdf(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
    version_id: int | None = None,
):
    """Exact visual preview rendered through Microsoft Word/Excel → PDF."""
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    kind = preview_service.preview_kind(document)
    if kind not in {"docx", "xlsx", "pptx"}:
        raise HTTPException(
            status_code=400,
            detail="PDF preview is only for Word, Excel, or PowerPoint documents",
        )
    path = _file_path_for_preview(db, user, document, version_id)
    if path is None or not path.exists():
        raise HTTPException(status_code=404, detail="File missing")

    if kind == "docx":
        pdf_path = try_render_docx_to_pdf(path)
        if pdf_path is None or not pdf_path.exists():
            raise HTTPException(
                status_code=503,
                detail="Exact Word preview unavailable. Is Microsoft Word installed?",
            )
        label = "Word"
    elif kind == "xlsx":
        pdf_path = try_render_xlsx_to_pdf(path)
        if pdf_path is None or not pdf_path.exists():
            raise HTTPException(
                status_code=503,
                detail="Exact Excel preview unavailable. Is Microsoft Excel installed?",
            )
        label = "Excel"
    else:
        pdf_path = try_render_pptx_to_pdf(path)
        if pdf_path is None or not pdf_path.exists():
            raise HTTPException(
                status_code=503,
                detail="Exact PowerPoint preview unavailable. Is Microsoft PowerPoint installed?",
            )
        label = "PowerPoint"

    return FileResponse(
        pdf_path,
        media_type="application/pdf",
        filename=f"{Path(document.original_filename).stem}.pdf",
        content_disposition_type="inline",
        headers={"X-Preview-Source": label},
    )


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

    pdf_source = path
    if kind == "docx":
        pdf_source = try_render_docx_to_pdf(path)
        if pdf_source is None or not pdf_source.exists():
            raise HTTPException(status_code=400, detail="Scan page preview not available")
    elif kind != "pdf":
        raise HTTPException(status_code=400, detail="Scan page preview not available")

    with pymupdf.open(str(pdf_source)) as pdf:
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


def _download_media_type(document) -> str:
    mime = (document.mime_type or "").strip()
    if mime and mime not in ("application/octet-stream", "binary/octet-stream"):
        return mime
    ext = Path(document.original_filename or "").suffix.lower()
    return {
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".pdf": "application/pdf",
    }.get(ext, mime or "application/octet-stream")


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
        media_type=_download_media_type(document),
    )


@router.get("/api/documents/{document_id}/versions")
async def document_versions(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    owned = document_service.get_user_document(db, user, document_id)
    accessible = owned or share_service.user_can_access_document(db, user, document_id)
    if accessible is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    payload = document_service.list_edit_history(db, accessible)
    payload["can_edit"] = owned is not None
    kind = preview_service.preview_kind(accessible)
    ext = document_service._extension(accessible.original_filename)
    payload["kind"] = kind
    payload["extension"] = ext
    payload["is_image"] = kind == "image"
    payload["editable"] = ext in EDITABLE_EXTS and owned is not None
    return payload


@router.get("/api/documents/{document_id}/editor-payload")
async def document_editor_payload(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        return editor_service.get_editor_payload(document)
    except EditorServiceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/documents/{document_id}/local-edit-url")
async def local_edit_url(
    document_id: int,
    request: Request,
    db: DbSession,
    user: CurrentUser,
):
    """Signed download URL so Office/apps on the user's device can fetch the file (no session cookie)."""
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    kind = preview_service.preview_kind(document)
    if kind not in {"docx", "xlsx", "pptx"}:
        raise HTTPException(
            status_code=400,
            detail="Local app edit is only for Word, Excel, or PowerPoint files.",
        )
    token = create_local_edit_token(user.id, document.id)
    base = str(request.base_url).rstrip("/")
    url = (
        f"{base}/documents/{document.id}/local-edit"
        f"?token={quote(token, safe='')}"
    )
    return {
        "url": url,
        "filename": document.original_filename,
        "kind": kind,
    }


@router.get("/documents/{document_id}/local-edit")
async def local_edit_download(
    document_id: int,
    token: str,
    db: DbSession,
):
    decoded = decode_local_edit_token(token)
    if decoded is None or decoded[1] != document_id:
        raise HTTPException(status_code=403, detail="Invalid or expired edit link.")
    user_id, _ = decoded
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=403, detail="Invalid edit link.")
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    path = document_service.document_path(document)
    if not path.exists():
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(
        path,
        filename=document.original_filename,
        media_type=_download_media_type(document),
    )


@router.post("/api/documents/{document_id}/edit-word/start")
async def edit_word_start(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if preview_service.preview_kind(document) != "docx":
        raise HTTPException(status_code=400, detail="Word desktop edit is only for .docx files.")
    path = document_service.document_path(document)
    try:
        return docx_word_edit.start_word_edit_session(
            user_id=user.id,
            document_id=document.id,
            source_path=path,
            original_filename=document.original_filename,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/documents/{document_id}/edit-word/status")
async def edit_word_status(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return docx_word_edit.word_edit_status(user_id=user.id, document_id=document.id)


@router.post("/api/documents/{document_id}/edit-word/autosave")
async def edit_word_autosave(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        old_path = document_service.document_path(document)
        data = docx_word_edit.snapshot_working_docx_bytes(
            user_id=user.id, document_id=document.id
        )
        prev_version = int(document.edit_version or 0)
        updated = document_service.apply_edited_bytes(
            db,
            user,
            document,
            data,
            mime_type=(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            ),
        )
        unchanged = int(updated.edit_version or 0) == prev_version
        if not unchanged:
            try:
                docx_word_edit.invalidate_docx_preview_cache(old_path)
                docx_word_edit.invalidate_docx_preview_cache(
                    document_service.document_path(updated)
                )
            except Exception:
                pass
            background_tasks.add_task(process_document, updated.id)
        return {
            "ok": True,
            "unchanged": unchanged,
            "document": {
                "id": updated.id,
                "name": updated.original_filename,
                "size_label": format_bytes(updated.file_size or 0),
                "edit_version": updated.edit_version,
            },
            "history": document_service.list_edit_history(db, updated),
        }
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})


@router.post("/api/documents/{document_id}/edit-word/finish")
async def edit_word_finish(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        old_path = document_service.document_path(document)
        data = docx_word_edit.read_working_docx_bytes(
            user_id=user.id, document_id=document.id
        )
        updated = document_service.apply_edited_bytes(
            db,
            user,
            document,
            data,
            mime_type=(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            ),
        )
    except DocumentServiceError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    try:
        docx_word_edit.invalidate_docx_preview_cache(old_path)
        docx_word_edit.invalidate_docx_preview_cache(
            document_service.document_path(updated)
        )
    except Exception:
        pass
    docx_word_edit.cleanup_word_edit_session(user_id=user.id, document_id=document_id)
    background_tasks.add_task(process_document, updated.id)
    return {
        "ok": True,
        "document": {
            "id": updated.id,
            "name": updated.original_filename,
            "size_label": format_bytes(updated.file_size or 0),
            "edit_version": updated.edit_version,
        },
    }


@router.post("/api/documents/{document_id}/edit-word/cancel")
async def edit_word_cancel(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    docx_word_edit.cleanup_word_edit_session(
        user_id=user.id, document_id=document.id, close_word=True
    )
    return {"ok": True}


@router.post("/api/documents/{document_id}/edit-excel/start")
async def edit_excel_start(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if preview_service.preview_kind(document) != "xlsx":
        raise HTTPException(status_code=400, detail="Excel desktop edit is only for .xlsx files.")
    path = document_service.document_path(document)
    try:
        return xlsx_excel_edit.start_excel_edit_session(
            user_id=user.id,
            document_id=document.id,
            source_path=path,
            original_filename=document.original_filename,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/documents/{document_id}/edit-excel/status")
async def edit_excel_status(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return xlsx_excel_edit.excel_edit_status(user_id=user.id, document_id=document.id)


@router.post("/api/documents/{document_id}/edit-excel/autosave")
async def edit_excel_autosave(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        old_path = document_service.document_path(document)
        data = xlsx_excel_edit.snapshot_working_xlsx_bytes(
            user_id=user.id, document_id=document.id
        )
        prev_version = int(document.edit_version or 0)
        updated = document_service.apply_edited_bytes(
            db,
            user,
            document,
            data,
            mime_type=(
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            ),
        )
        unchanged = int(updated.edit_version or 0) == prev_version
        if not unchanged:
            try:
                xlsx_excel_edit.invalidate_excel_preview_cache(old_path)
                xlsx_excel_edit.invalidate_excel_preview_cache(
                    document_service.document_path(updated)
                )
            except Exception:
                pass
            background_tasks.add_task(process_document, updated.id)
        return {
            "ok": True,
            "unchanged": unchanged,
            "document": {
                "id": updated.id,
                "name": updated.original_filename,
                "size_label": format_bytes(updated.file_size or 0),
                "edit_version": updated.edit_version,
            },
            "history": document_service.list_edit_history(db, updated),
        }
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})


@router.post("/api/documents/{document_id}/edit-excel/finish")
async def edit_excel_finish(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        old_path = document_service.document_path(document)
        data = xlsx_excel_edit.read_working_xlsx_bytes(
            user_id=user.id, document_id=document.id
        )
        updated = document_service.apply_edited_bytes(
            db,
            user,
            document,
            data,
            mime_type=(
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            ),
        )
    except DocumentServiceError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    try:
        xlsx_excel_edit.invalidate_excel_preview_cache(old_path)
        xlsx_excel_edit.invalidate_excel_preview_cache(
            document_service.document_path(updated)
        )
    except Exception:
        pass
    xlsx_excel_edit.cleanup_excel_edit_session(user_id=user.id, document_id=document_id)
    background_tasks.add_task(process_document, updated.id)
    return {
        "ok": True,
        "document": {
            "id": updated.id,
            "name": updated.original_filename,
            "size_label": format_bytes(updated.file_size or 0),
            "edit_version": updated.edit_version,
        },
        "history": document_service.list_edit_history(db, updated),
    }


@router.post("/api/documents/{document_id}/edit-excel/cancel")
async def edit_excel_cancel(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    xlsx_excel_edit.cleanup_excel_edit_session(
        user_id=user.id, document_id=document.id, close_excel=True
    )
    return {"ok": True}


PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


@router.post("/api/documents/{document_id}/edit-ppt/start")
async def edit_ppt_start(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if preview_service.preview_kind(document) != "pptx":
        raise HTTPException(status_code=400, detail="PowerPoint desktop edit is only for .pptx files.")
    path = document_service.document_path(document)
    try:
        return pptx_powerpoint_edit.start_ppt_edit_session(
            user_id=user.id,
            document_id=document.id,
            source_path=path,
            original_filename=document.original_filename,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/documents/{document_id}/edit-ppt/status")
async def edit_ppt_status(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return pptx_powerpoint_edit.ppt_edit_status(user_id=user.id, document_id=document.id)


@router.post("/api/documents/{document_id}/edit-ppt/autosave")
async def edit_ppt_autosave(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        old_path = document_service.document_path(document)
        data = pptx_powerpoint_edit.snapshot_working_pptx_bytes(
            user_id=user.id, document_id=document.id
        )
        prev_version = int(document.edit_version or 0)
        updated = document_service.apply_edited_bytes(
            db,
            user,
            document,
            data,
            mime_type=PPTX_MIME,
        )
        unchanged = int(updated.edit_version or 0) == prev_version
        if not unchanged:
            try:
                pptx_powerpoint_edit.invalidate_ppt_preview_cache(old_path)
                pptx_powerpoint_edit.invalidate_ppt_preview_cache(
                    document_service.document_path(updated)
                )
            except Exception:
                pass
            background_tasks.add_task(process_document, updated.id)
        return {
            "ok": True,
            "unchanged": unchanged,
            "document": {
                "id": updated.id,
                "name": updated.original_filename,
                "size_label": format_bytes(updated.file_size or 0),
                "edit_version": updated.edit_version,
            },
            "history": document_service.list_edit_history(db, updated),
        }
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})


@router.post("/api/documents/{document_id}/edit-ppt/cancel")
async def edit_ppt_cancel(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    pptx_powerpoint_edit.cleanup_ppt_edit_session(
        user_id=user.id, document_id=document.id, close_ppt=True
    )
    return {"ok": True}


PDF_MIME = "application/pdf"


@router.post("/api/documents/{document_id}/edit-pdf/start")
async def edit_pdf_start(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if preview_service.preview_kind(document) != "pdf":
        raise HTTPException(status_code=400, detail="PDF desktop edit is only for .pdf files.")
    path = document_service.document_path(document)
    try:
        return pdf_word_edit.start_pdf_edit_session(
            user_id=user.id,
            document_id=document.id,
            source_path=path,
            original_filename=document.original_filename,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/documents/{document_id}/edit-pdf/status")
async def edit_pdf_status(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return pdf_word_edit.pdf_edit_status(user_id=user.id, document_id=document.id)


@router.post("/api/documents/{document_id}/edit-pdf/autosave")
async def edit_pdf_autosave(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        data = pdf_word_edit.snapshot_working_pdf_bytes(
            user_id=user.id, document_id=document.id
        )
        prev_version = int(document.edit_version or 0)
        updated = document_service.apply_edited_bytes(
            db,
            user,
            document,
            data,
            mime_type=PDF_MIME,
        )
        unchanged = int(updated.edit_version or 0) == prev_version
        if not unchanged:
            background_tasks.add_task(process_document, updated.id)
        return {
            "ok": True,
            "unchanged": unchanged,
            "document": {
                "id": updated.id,
                "name": updated.original_filename,
                "size_label": format_bytes(updated.file_size or 0),
                "edit_version": updated.edit_version,
            },
            "history": document_service.list_edit_history(db, updated),
        }
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})


@router.post("/api/documents/{document_id}/edit-pdf/cancel")
async def edit_pdf_cancel(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    pdf_word_edit.cleanup_pdf_edit_session(
        user_id=user.id, document_id=document.id, close_word=True
    )
    return {"ok": True}


@router.post("/api/documents/{document_id}/edit")
async def edit_document(
    document_id: int,
    background_tasks: BackgroundTasks,
    db: DbSession,
    user: CurrentUser,
    request: Request,
):
    document = document_service.get_user_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")

    before_stored = document.stored_filename
    before_version = document.edit_version
    content_type = (request.headers.get("content-type") or "").lower()
    try:
        if "application/json" in content_type:
            body = await request.json()
            if not isinstance(body, dict):
                raise DocumentServiceError("Invalid editor payload.")
            # Accept either { ...editor fields } or { "editor": {...} }
            payload = body.get("editor") if isinstance(body.get("editor"), dict) else body
            if not isinstance(payload, dict) or not payload:
                raise DocumentServiceError("No edited content provided.")
            updated = document_service.save_edited_payload(db, user, document, payload)
        else:
            # Raise part size so image-heavy edits are not capped at Starlette's 1MB default.
            form = await request.form(max_part_size=multipart_part_limit())
            editor_json = form.get("editor_json")
            editor_file = form.get("editor_json_file")
            file = form.get("file")
            if editor_file is not None and getattr(editor_file, "read", None):
                raw = await editor_file.read()
                payload = editor_service.parse_editor_json(
                    raw.decode("utf-8", errors="replace")
                )
                updated = document_service.save_edited_payload(db, user, document, payload)
            elif editor_json:
                payload = editor_service.parse_editor_json(str(editor_json))
                updated = document_service.save_edited_payload(db, user, document, payload)
            elif file is not None and getattr(file, "filename", None):
                updated = await document_service.save_edited_upload(db, user, document, file)
            else:
                raise DocumentServiceError("No edited content provided.")
    except DocumentServiceError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})
    except EditorServiceError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    unchanged = (
        updated.stored_filename == before_stored
        and updated.edit_version == before_version
    )
    if not unchanged:
        try:
            if preview_service.preview_kind(updated) == "xlsx":
                invalidate_xlsx_preview_cache(document_service.document_path(updated))
        except Exception:
            pass
        background_tasks.add_task(process_document, updated.id)
    return {
        "ok": True,
        "unchanged": unchanged,
        "document": {
            "id": updated.id,
            "name": updated.original_filename,
            "size_label": format_bytes(updated.file_size or 0),
            "edit_version": updated.edit_version,
            "status": updated.status,
            "kind": preview_service.preview_kind(updated),
        },
        "history": document_service.list_edit_history(db, updated),
    }


@router.get("/api/documents/{document_id}/versions/{version_id}/download")
async def download_document_version(
    document_id: int,
    version_id: int,
    db: DbSession,
    user: CurrentUser,
):
    pair = document_service.get_document_version(db, user, document_id, version_id)
    if pair is None:
        raise HTTPException(status_code=404, detail="Version not found.")
    document, version = pair
    path = document_service.version_path(document, version)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Version file missing.")
    return FileResponse(
        path,
        filename=version.original_filename,
        media_type=_download_media_type(version),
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
        document_service.soft_delete_document(db, user, document)
    target = "/dashboard"
    if next and next.startswith("/") and not next.startswith("//"):
        target = next
    return RedirectResponse(url=target, status_code=303)


@router.post("/documents/{document_id}/purge")
async def purge_document(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
    next: str | None = Form(None),
):
    document = document_service.get_user_document(
        db, user, document_id, include_trashed=True
    )
    if document is not None and document.deleted_at is not None:
        document_service.delete_document(db, user, document)
    target = "/trash"
    if next and next.startswith("/") and not next.startswith("//"):
        target = next
    return RedirectResponse(url=target, status_code=303)


@router.post("/documents/{document_id}/restore")
async def restore_document_endpoint(
    document_id: int,
    db: DbSession,
    user: CurrentUser,
    next: str | None = Form(None),
):
    document = document_service.get_user_document(
        db, user, document_id, include_trashed=True
    )
    if document is None or document.deleted_at is None:
        raise HTTPException(status_code=404, detail="Document not found in Trash")
    document_service.restore_document(db, user, document)
    target = "/trash"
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
