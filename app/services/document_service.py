from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import UploadFile
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models.document import Document, DocumentPage, DocumentStatus
from app.models.user import User


class DocumentServiceError(Exception):
    pass


def _sanitize_filename(filename: str) -> str:
    name = Path(filename).name
    name = re.sub(r"[^\w.\- ]+", "_", name, flags=re.UNICODE).strip()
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
            f"Unsupported file type '{ext}'. Only pictures and documents are allowed "
            "(PNG, JPG, TIFF, PDF, DOCX, XLSX, PPTX). App/program files are blocked."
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
            if size > settings.max_upload_size:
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
) -> list[Document]:
    """
    List documents for a user.

    folder_id:
      - Ellipsis (...): no folder filter (all documents)
      - None: only root (no folder)
      - int: only that folder
    """
    query = db.query(Document).filter(Document.user_id == user.id)
    if favorites_only:
        query = query.filter(Document.is_favorite.is_(True))
    if folder_id is not ...:
        if folder_id is None:
            query = query.filter(Document.folder_id.is_(None))
        else:
            query = query.filter(Document.folder_id == folder_id)
    return query.order_by(Document.created_at.desc()).all()


def get_user_document(db: Session, user: User, document_id: int) -> Document | None:
    return (
        db.query(Document)
        .filter(Document.id == document_id, Document.user_id == user.id)
        .first()
    )


def search_documents(
    db: Session,
    user: User,
    query: str,
    favorites_only: bool = False,
) -> list[Document]:
    """Return documents matching filename or extracted/OCR content."""
    q = query.strip()
    if not q:
        return list_documents(db, user, favorites_only=favorites_only)

    term = f"%{q}%"
    filters = [
        Document.user_id == user.id,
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
) -> list[dict]:
    """
    Autocomplete from uploaded filenames and OCR/extracted content keywords.
    """
    q = query.strip()
    if len(q) < 1:
        return []

    documents = list_documents(db, user, favorites_only=favorites_only)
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
            Document.status == DocumentStatus.READY.value,
            DocumentPage.content.ilike(term),
        )
    )
    if favorites_only:
        page_query = page_query.filter(Document.is_favorite.is_(True))

    for page, doc in page_query.limit(40).all():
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


def delete_document(db: Session, user: User, document: Document) -> None:
    path = document_path(document)
    db.delete(document)
    db.commit()
    path.unlink(missing_ok=True)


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
