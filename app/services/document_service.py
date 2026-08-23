from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import UploadFile
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models.document import Document, DocumentPage, DocumentStatus, DocumentVersion
from app.models.user import User
from app.services.dashboard_stats import format_bytes


class DocumentServiceError(Exception):
    pass


EDITED_NAME_RE = re.compile(r"^(?P<base>.+)\(Editedv(?P<num>\d+)\)$", re.IGNORECASE)
EDITABLE_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".tiff",
    ".tif",
    ".pdf",
    ".docx",
    ".xlsx",
    ".pptx",
    ".txt",
}


def _sanitize_filename(filename: str) -> str:
    name = Path(filename).name
    name = re.sub(r"[^\w.\- ()]+", "_", name, flags=re.UNICODE).strip()
    return name or "upload.bin"


def _extension(filename: str) -> str:
    return Path(filename).suffix.lower()


def user_upload_dir(user_id: int) -> Path:
    path = settings.upload_dir / str(user_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def document_path(document: Document) -> Path:
    return settings.upload_dir / str(document.user_id) / document.stored_filename


async def save_upload(
    db: Session,
    user: User,
    upload: UploadFile,
    folder_id: int | None = None,
) -> Document:
    if not upload.filename:
        raise DocumentServiceError("Filename is required.")

    ext = _extension(upload.filename)
    if ext not in settings.allowed_extensions:
        raise DocumentServiceError(
            f"Unsupported file type '{ext}'. Pictures, documents, and videos are allowed "
            "(PNG, JPG, TIFF, PDF, DOCX, XLSX, PPTX, TXT). App/program files are blocked."
        )
    if ext == ".doc":
        raise DocumentServiceError("Legacy .doc is not supported. Please upload .docx.")
    if ext in {".xls", ".ppt"}:
        raise DocumentServiceError(
            f"Legacy {ext} is not supported. Please upload .xlsx or .pptx."
        )

    resolved_folder_id: int | None = None
    if folder_id is not None:
        from app.services import folder_service

        folder = folder_service.get_user_folder(db, user, folder_id)
        if folder is None:
            raise DocumentServiceError("Folder not found.")
        resolved_folder_id = folder.id

    original = _sanitize_filename(upload.filename)
    stored = f"{uuid.uuid4().hex}{ext}"
    dest = user_upload_dir(user.id) / stored

    size = 0
    chunk_size = 1024 * 1024
    with dest.open("wb") as out:
        while True:
            chunk = await upload.read(chunk_size)
            if not chunk:
                break
            size += len(chunk)
            if settings.max_upload_size > 0 and size > settings.max_upload_size:
                out.close()
                dest.unlink(missing_ok=True)
                max_mb = settings.max_upload_size // (1024 * 1024)
                raise DocumentServiceError(f"File exceeds maximum size of {max_mb} MB.")
            out.write(chunk)

    mime = upload.content_type or "application/octet-stream"
    document = Document(
        user_id=user.id,
        folder_id=resolved_folder_id,
        original_filename=original,
        stored_filename=stored,
        mime_type=mime,
        file_size=size,
        status=DocumentStatus.PENDING.value,
    )
    db.add(document)
    db.commit()
    db.refresh(document)
    return document


def list_documents(
    db: Session,
    user: User,
    favorites_only: bool = False,
    folder_id: int | None | object = ...,
    *,
    trashed_only: bool = False,
) -> list[Document]:
    """
    List documents for a user.

    folder_id:
      - Ellipsis (...): no folder filter (all documents)
      - None: only root (no folder)
      - int: only that folder
    """
    query = db.query(Document).filter(Document.user_id == user.id)
    if trashed_only:
        query = query.filter(Document.deleted_at.is_not(None))
    else:
        query = query.filter(Document.deleted_at.is_(None))
    if favorites_only:
        query = query.filter(Document.is_favorite.is_(True))
    if folder_id is not ...:
        if folder_id is None:
            query = query.filter(Document.folder_id.is_(None))
        else:
            query = query.filter(Document.folder_id == folder_id)
    order_col = Document.deleted_at.desc() if trashed_only else Document.created_at.desc()
    return query.order_by(order_col).all()


def get_user_document(
    db: Session,
    user: User,
    document_id: int,
    *,
    include_trashed: bool = False,
) -> Document | None:
    query = db.query(Document).filter(Document.id == document_id, Document.user_id == user.id)
    if not include_trashed:
        query = query.filter(Document.deleted_at.is_(None))
    return query.first()


def search_documents(
    db: Session,
    user: User,
    query: str,
    favorites_only: bool = False,
    folder_id: int | None = None,
) -> list[Document]:
    """Return documents matching filename or extracted/OCR content."""
    q = query.strip()
    if not q:
        return list_documents(
            db, user, favorites_only=favorites_only, folder_id=folder_id if folder_id is not None else ...
        )

    term = f"%{q}%"
    filters = [
        Document.user_id == user.id,
        Document.deleted_at.is_(None),
        or_(
            Document.original_filename.ilike(term),
            and_(
                Document.status == DocumentStatus.READY.value,
                Document.id.in_(
                    db.query(DocumentPage.document_id)
                    .filter(DocumentPage.content.ilike(term))
                    .distinct()
                ),
            ),
        ),
    ]
    if favorites_only:
        filters.append(Document.is_favorite.is_(True))
    if folder_id is not None:
        from app.services.folder_service import folder_tree_ids

        tree_ids = folder_tree_ids(db, user, folder_id)
        if not tree_ids:
            return []
        filters.append(Document.folder_id.in_(tree_ids))

    return (
        db.query(Document)
        .filter(*filters)
        .order_by(Document.created_at.desc())
        .all()
    )


def set_favorite(db: Session, user: User, document_id: int, is_favorite: bool) -> Document | None:
    document = get_user_document(db, user, document_id)
    if document is None:
        return None
    document.is_favorite = is_favorite
    db.commit()
    db.refresh(document)
    return document


def toggle_favorite(db: Session, user: User, document_id: int) -> Document | None:
    document = get_user_document(db, user, document_id)
    if document is None:
        return None
    document.is_favorite = not bool(document.is_favorite)
    db.commit()
    db.refresh(document)
    return document


def _content_keyword_hits(content: str, query: str, limit: int = 3) -> list[str]:
    """Return matching words/phrases from OCR/extracted text."""
    if not content or not query:
        return []
    text = re.sub(r"\s+", " ", content).strip()
    if not text:
        return []

    q_lower = query.lower()
    hits: list[str] = []
    seen: set[str] = set()

    # Prefer whole words / tokens that contain the query
    for token in re.findall(r"[A-Za-z0-9][A-Za-z0-9._'-]{1,64}", text):
        if q_lower in token.lower() and token.lower() not in seen:
            seen.add(token.lower())
            hits.append(token)
            if len(hits) >= limit:
                return hits

    # Fallback: short snippet around first match
    idx = text.lower().find(q_lower)
    if idx >= 0 and q_lower not in seen:
        start = max(0, idx - 20)
        end = min(len(text), idx + len(query) + 28)
        snippet = text[start:end].strip()
        if start > 0:
            snippet = "…" + snippet
        if end < len(text):
            snippet = snippet + "…"
        hits.append(snippet)
    return hits


def search_suggestions(
    db: Session,
    user: User,
    query: str,
    limit: int = 10,
    favorites_only: bool = False,
    type_filter: str | None = None,
    folder_id: int | None = None,
) -> list[dict]:
    """
    Autocomplete from uploaded filenames and OCR/extracted content keywords.
    When folder_id is set, only files inside that folder (and nested folders).
    """
    from app.services.file_type_filter import filter_documents_by_type, matches_type_filter
    from app.services.preview_service import preview_kind
    from app.services.folder_service import folder_tree_ids

    q = query.strip()
    if len(q) < 1:
        return []

    tree_ids: list[int] | None = None
    if folder_id is not None:
        tree_ids = folder_tree_ids(db, user, folder_id)
        if not tree_ids:
            return []

    documents = filter_documents_by_type(
        list_documents(db, user, favorites_only=favorites_only),
        type_filter,
    )
    if tree_ids is not None:
        allowed = set(tree_ids)
        documents = [doc for doc in documents if doc.folder_id in allowed]
    q_lower = q.lower()
    suggestions: list[dict] = []
    seen: set[str] = set()

    def add(label: str, value: str, kind: str, doc_id: int | None = None) -> None:
        key = f"{kind}|{value.lower()}"
        if key in seen:
            return
        if q_lower not in value.lower() and q_lower not in label.lower():
            return
        seen.add(key)
        suggestions.append(
            {
                "label": label,
                "value": value,
                "kind": kind,
                "document_id": doc_id,
            }
        )

    # 1) Filenames / name tokens from all uploads
    for doc in documents:
        name = doc.original_filename or ""
        stem = Path(name).stem
        add(name, name, "file", doc.id)
        if preview_kind(doc) == "video":
            continue
        if stem and stem.lower() != name.lower():
            add(stem, stem, "keyword", doc.id)

        for token in re.split(r"[_\-\s.]+", stem):
            if len(token) >= 2:
                add(token, token, "keyword", doc.id)
        camel_parts = re.findall(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])", stem)
        for token in camel_parts:
            if len(token) >= 2:
                add(token, token, "keyword", doc.id)

    # 2) Keywords found inside READY OCR / extracted text
    term = f"%{q}%"
    page_query = (
        db.query(DocumentPage, Document)
        .join(Document, Document.id == DocumentPage.document_id)
        .filter(
            Document.user_id == user.id,
            Document.deleted_at.is_(None),
            Document.status == DocumentStatus.READY.value,
            DocumentPage.content.ilike(term),
        )
    )
    if favorites_only:
        page_query = page_query.filter(Document.is_favorite.is_(True))
    if tree_ids is not None:
        page_query = page_query.filter(Document.folder_id.in_(tree_ids))

    for page, doc in page_query.limit(40).all():
        if not matches_type_filter(doc, type_filter):
            continue
        if preview_kind(doc) == "video":
            continue
        for hit in _content_keyword_hits(page.content or "", q, limit=2):
            add(hit, hit, "content", doc.id)
            # Also suggest searching the filename when content matches
            add(doc.original_filename, doc.original_filename, "file", doc.id)
        if len(suggestions) >= limit * 4:
            break

    kind_rank = {"file": 0, "content": 1, "keyword": 2}
    suggestions.sort(
        key=lambda item: (
            kind_rank.get(item["kind"], 9),
            item["label"].lower(),
        )
    )
    return suggestions[:limit]


def soft_delete_document(db: Session, user: User, document: Document) -> None:
    """Move a document to Trash (reversible until permanently deleted)."""
    if document.user_id != user.id:
        return
    if document.deleted_at is not None:
        return
    document.deleted_at = datetime.now(timezone.utc)
    db.commit()


def restore_document(db: Session, user: User, document: Document) -> None:
    """Restore a trashed document back into My Documents."""
    if document.user_id != user.id or document.deleted_at is None:
        return
    if document.folder_id is not None:
        from app.services import folder_service

        folder = folder_service.get_user_folder(
            db, user, document.folder_id, include_trashed=True
        )
        if folder is None or folder.deleted_at is not None:
            document.folder_id = None
    document.deleted_at = None
    db.commit()


def list_trash_documents(db: Session, user: User) -> list[Document]:
    """Documents in Trash that were deleted on their own (not via parent folder)."""
    from app.models.folder import Folder

    rows = (
        db.query(Document)
        .outerjoin(Folder, Folder.id == Document.folder_id)
        .filter(
            Document.user_id == user.id,
            Document.deleted_at.is_not(None),
            or_(Document.folder_id.is_(None), Folder.deleted_at.is_(None)),
        )
        .order_by(Document.deleted_at.desc())
        .all()
    )
    return rows


def search_trash_documents(db: Session, user: User, query: str) -> list[Document]:
    """Trash documents matching filename or extracted/OCR content."""
    q = query.strip()
    if not q:
        return list_trash_documents(db, user)

    term = f"%{q}%"
    from app.models.folder import Folder

    return (
        db.query(Document)
        .outerjoin(Folder, Folder.id == Document.folder_id)
        .filter(
            Document.user_id == user.id,
            Document.deleted_at.is_not(None),
            or_(Document.folder_id.is_(None), Folder.deleted_at.is_(None)),
            or_(
                Document.original_filename.ilike(term),
                and_(
                    Document.status == DocumentStatus.READY.value,
                    Document.id.in_(
                        db.query(DocumentPage.document_id)
                        .filter(DocumentPage.content.ilike(term))
                        .distinct()
                    ),
                ),
            ),
        )
        .order_by(Document.deleted_at.desc())
        .all()
    )


def search_trash_suggestions(
    db: Session,
    user: User,
    query: str,
    limit: int = 10,
) -> list[dict]:
    """
    Autocomplete for Trash: filenames, keywords, and OCR/extracted content.
    Returns [] when Trash is empty or nothing matches.
    """
    from app.services.folder_service import folder_display_name, list_trash_folders
    from app.services.preview_service import preview_kind

    q = query.strip()
    if len(q) < 1:
        return []

    trash_folders = list_trash_folders(db, user)
    trash_documents = list_trash_documents(db, user)
    if not trash_folders and not trash_documents:
        return []

    q_lower = q.lower()
    suggestions: list[dict] = []
    seen: set[str] = set()

    def add(label: str, value: str, kind: str, doc_id: int | None = None) -> None:
        key = f"{kind}|{value.lower()}"
        if key in seen:
            return
        if q_lower not in value.lower() and q_lower not in label.lower():
            return
        seen.add(key)
        suggestions.append(
            {
                "label": label,
                "value": value,
                "kind": kind,
                "document_id": doc_id,
            }
        )

    for folder in trash_folders:
        name = folder_display_name(folder.name)
        add(name, name, "folder", None)
        for token in re.split(r"[_\-\s.]+", name):
            if len(token) >= 2:
                add(token, token, "keyword", None)

    for doc in trash_documents:
        name = doc.original_filename or ""
        stem = Path(name).stem
        add(name, name, "file", doc.id)
        if preview_kind(doc) == "video":
            continue
        if stem and stem.lower() != name.lower():
            add(stem, stem, "keyword", doc.id)
        for token in re.split(r"[_\-\s.]+", stem):
            if len(token) >= 2:
                add(token, token, "keyword", doc.id)
        camel_parts = re.findall(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])", stem)
        for token in camel_parts:
            if len(token) >= 2:
                add(token, token, "keyword", doc.id)

    if trash_documents:
        trash_ids = [doc.id for doc in trash_documents]
        term = f"%{q}%"
        page_query = (
            db.query(DocumentPage, Document)
            .join(Document, Document.id == DocumentPage.document_id)
            .filter(
                Document.id.in_(trash_ids),
                Document.status == DocumentStatus.READY.value,
                DocumentPage.content.ilike(term),
            )
        )
        for page, doc in page_query.limit(40).all():
            if preview_kind(doc) == "video":
                continue
            for hit in _content_keyword_hits(page.content or "", q, limit=2):
                add(hit, hit, "content", doc.id)
                add(doc.original_filename, doc.original_filename, "file", doc.id)
            if len(suggestions) >= limit * 4:
                break

    kind_rank = {"file": 0, "folder": 0, "content": 1, "keyword": 2}
    suggestions.sort(
        key=lambda item: (
            kind_rank.get(item["kind"], 9),
            item["label"].lower(),
        )
    )
    return suggestions[:limit]


def delete_document(db: Session, user: User, document: Document) -> None:
    """Permanently delete a document and its stored files."""
    version_paths = [
        settings.upload_dir / str(document.user_id) / v.stored_filename
        for v in (document.versions or [])
    ]
    path = document_path(document)
    db.delete(document)
    db.commit()
    path.unlink(missing_ok=True)
    for vp in version_paths:
        vp.unlink(missing_ok=True)


def version_label(version_number: int) -> str:
    if version_number <= 0:
        return "Original"
    return f"Editedv{version_number}"


def split_edited_filename(filename: str) -> tuple[str, int, str]:
    """Return (base_stem, current_edit_num, extension)."""
    path = Path(filename)
    stem = path.stem
    ext = path.suffix
    match = EDITED_NAME_RE.match(stem)
    if match:
        return match.group("base"), int(match.group("num")), ext
    return stem, 0, ext


def next_edited_filename(current_filename: str) -> tuple[str, int]:
    base, current_num, ext = split_edited_filename(current_filename)
    nxt = current_num + 1
    return f"{base}(Editedv{nxt}){ext}", nxt


def version_path(document: Document, version: DocumentVersion) -> Path:
    return settings.upload_dir / str(document.user_id) / version.stored_filename


def list_edit_history(db: Session, document: Document) -> dict:
    versions = (
        db.query(DocumentVersion)
        .filter(DocumentVersion.document_id == document.id)
        .order_by(DocumentVersion.version_number.desc())
        .all()
    )
    next_name, next_num = next_edited_filename(document.original_filename)
    current_label = version_label(int(document.edit_version or 0))
    if int(document.edit_version or 0) <= 0:
        current_label = "Original"
    return {
        "document_id": document.id,
        "can_edit": True,
        "current": {
            "filename": document.original_filename,
            "version_number": int(document.edit_version or 0),
            "label": current_label if int(document.edit_version or 0) > 0 else "Current",
            "size_label": format_bytes(document.file_size or 0),
            "is_current": True,
        },
        "next_filename": next_name,
        "next_version_number": next_num,
        "versions": [
            {
                "id": v.id,
                "version_number": v.version_number,
                "label": v.label,
                "filename": v.original_filename,
                "size_label": format_bytes(v.file_size or 0),
                "created_at": v.created_at.isoformat() if v.created_at else None,
                "created_label": (
                    v.created_at.strftime("%b %d, %Y %I:%M %p") if v.created_at else "—"
                ),
                "is_current": False,
            }
            for v in versions
        ],
    }


def apply_edited_bytes(
    db: Session,
    user: User,
    document: Document,
    data: bytes,
    *,
    mime_type: str | None = None,
) -> Document:
    if document.user_id != user.id:
        raise DocumentServiceError("Only the owner can edit this file.")

    current_ext = _extension(document.original_filename)
    if current_ext not in EDITABLE_EXTS:
        raise DocumentServiceError("This file type cannot be edited here yet.")

    size = len(data)
    if settings.max_upload_size > 0 and size > settings.max_upload_size:
        max_mb = settings.max_upload_size // (1024 * 1024)
        raise DocumentServiceError(f"File exceeds maximum size of {max_mb} MB.")
    if size <= 0:
        raise DocumentServiceError("Edited file is empty.")

    current_path = document_path(document)
    if current_path.exists():
        try:
            if current_path.read_bytes() == data:
                return document
        except OSError:
            pass

    # Archive the current file snapshot before replacing.
    archive = DocumentVersion(
        document_id=document.id,
        version_number=int(document.edit_version or 0),
        label=version_label(int(document.edit_version or 0)),
        original_filename=document.original_filename,
        stored_filename=document.stored_filename,
        mime_type=document.mime_type,
        file_size=document.file_size,
    )
    db.add(archive)

    new_filename, new_version = next_edited_filename(document.original_filename)
    stored = f"{uuid.uuid4().hex}{current_ext}"
    dest = user_upload_dir(user.id) / stored
    with dest.open("wb") as out:
        out.write(data)

    document.original_filename = _sanitize_filename(new_filename)
    document.stored_filename = stored
    if mime_type:
        document.mime_type = mime_type
    document.file_size = size
    document.edit_version = new_version
    document.status = DocumentStatus.PENDING.value
    document.error_message = None
    document.processed_at = None
    document.pages.clear()
    db.add(document)
    db.commit()
    db.refresh(document)
    return document


async def save_edited_upload(
    db: Session,
    user: User,
    document: Document,
    upload: UploadFile,
) -> Document:
    if not upload.filename:
        raise DocumentServiceError("Filename is required.")

    current_ext = _extension(document.original_filename)
    new_ext = _extension(upload.filename)
    if new_ext != current_ext:
        raise DocumentServiceError(
            f"Please save the same file type ({current_ext}) for this edit."
        )

    data = await upload.read()
    return apply_edited_bytes(
        db,
        user,
        document,
        data,
        mime_type=upload.content_type or document.mime_type,
    )


def save_edited_payload(
    db: Session,
    user: User,
    document: Document,
    payload: dict,
) -> Document:
    from app.services.editor_service import EditorServiceError, build_bytes_from_payload

    try:
        data, mime = build_bytes_from_payload(document, payload)
    except EditorServiceError as exc:
        raise DocumentServiceError(str(exc)) from exc
    return apply_edited_bytes(db, user, document, data, mime_type=mime)


def get_document_version(
    db: Session, user: User, document_id: int, version_id: int
) -> tuple[Document, DocumentVersion] | None:
    document = get_user_document(db, user, document_id)
    if document is None:
        # Allow shared users to download history of files they can access.
        from app.services import share_service

        document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return None
    version = (
        db.query(DocumentVersion)
        .filter(
            DocumentVersion.id == version_id,
            DocumentVersion.document_id == document.id,
        )
        .first()
    )
    if version is None:
        return None
    return document, version


def set_status(
    db: Session,
    document_id: int,
    status: DocumentStatus,
    error_message: str | None = None,
) -> None:
    document = db.get(Document, document_id)
    if document is None:
        return
    document.status = status.value
    document.error_message = error_message
    if status in (DocumentStatus.READY, DocumentStatus.FAILED):
        document.processed_at = datetime.now(timezone.utc)
    db.commit()


def replace_pages(
    db: Session,
    document_id: int,
    pages: list[tuple[int, str, str]],
) -> None:
    """Replace all pages for a document. pages: (page_number, content, method)."""
    document = db.get(Document, document_id)
    if document is None:
        return
    document.pages.clear()
    db.flush()
    for page_number, content, method in pages:
        db.add(
            DocumentPage(
                document_id=document_id,
                page_number=page_number,
                content=content or "",
                method=method,
            )
        )
    db.commit()
