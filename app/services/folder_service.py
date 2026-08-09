from __future__ import annotations

import re

from sqlalchemy.orm import Session

from app.models.folder import Folder
from app.models.user import User
from app.services import document_service
from app.services.document_service import DocumentServiceError


def _sanitize_folder_name(name: str) -> str:
    cleaned = re.sub(r"[\\/:*?\"<>|]+", "", (name or "")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:255]


def get_user_folder(db: Session, user: User, folder_id: int) -> Folder | None:
    return (
        db.query(Folder)
        .filter(Folder.id == folder_id, Folder.user_id == user.id)
        .first()
    )


def list_folders(
    db: Session,
    user: User,
    parent_id: int | None = None,
) -> list[Folder]:
    query = db.query(Folder).filter(Folder.user_id == user.id)
    if parent_id is None:
        query = query.filter(Folder.parent_id.is_(None))
    else:
        query = query.filter(Folder.parent_id == parent_id)
    return query.order_by(Folder.name.asc()).all()


def create_folder(
    db: Session,
    user: User,
    name: str,
    parent_id: int | None = None,
) -> Folder:
    cleaned = _sanitize_folder_name(name)
    if not cleaned:
        raise DocumentServiceError("Folder name is required.")

    if parent_id is not None and get_user_folder(db, user, parent_id) is None:
        raise DocumentServiceError("Parent folder not found.")

    existing = (
        db.query(Folder)
        .filter(
            Folder.user_id == user.id,
            Folder.parent_id == parent_id if parent_id is not None else Folder.parent_id.is_(None),
            Folder.name == cleaned,
        )
        .first()
    )
    if existing is not None:
        raise DocumentServiceError("A folder with that name already exists here.")

    return get_or_create_folder(db, user, cleaned, parent_id=parent_id)


def get_or_create_folder(
    db: Session,
    user: User,
    name: str,
    parent_id: int | None = None,
) -> Folder:
    cleaned = _sanitize_folder_name(name)
    if not cleaned:
        raise DocumentServiceError("Folder name is required.")

    if parent_id is not None and get_user_folder(db, user, parent_id) is None:
        raise DocumentServiceError("Parent folder not found.")

    existing = (
        db.query(Folder)
        .filter(
            Folder.user_id == user.id,
            Folder.parent_id == parent_id if parent_id is not None else Folder.parent_id.is_(None),
            Folder.name == cleaned,
        )
        .first()
    )
    if existing is not None:
        return existing

    folder = Folder(
        user_id=user.id,
        parent_id=parent_id,
        name=cleaned,
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    return folder


def ensure_folder_path(
    db: Session,
    user: User,
    parts: list[str],
    parent_id: int | None = None,
) -> int | None:
    """Create nested folders from path parts; return leaf folder id (or parent_id)."""
    current = parent_id
    for part in parts:
        cleaned = _sanitize_folder_name(part)
        if not cleaned or cleaned in {".", ".."}:
            continue
        folder = get_or_create_folder(db, user, cleaned, parent_id=current)
        current = folder.id
    return current


def normalize_relative_path(raw: str) -> list[str]:
    """Split a relative path into safe segments (folders + optional filename)."""
    text = (raw or "").replace("\\", "/").strip().lstrip("/")
    if not text:
        return []
    parts = [p.strip() for p in text.split("/") if p.strip()]
    safe: list[str] = []
    for part in parts:
        if part in {".", ".."}:
            continue
        cleaned = _sanitize_folder_name(part)
        if cleaned:
            safe.append(cleaned)
    return safe


def breadcrumb_for(db: Session, user: User, folder: Folder | None) -> list[dict]:
    crumbs = [{"id": None, "name": "My Documents"}]
    if folder is None:
        return crumbs

    chain: list[Folder] = []
    current: Folder | None = folder
    seen: set[int] = set()
    while current is not None and current.id not in seen:
        seen.add(current.id)
        chain.append(current)
        if current.parent_id is None:
            break
        current = get_user_folder(db, user, current.parent_id)

    for item in reversed(chain):
        crumbs.append({"id": item.id, "name": item.name})
    return crumbs


def delete_folder(db: Session, user: User, folder: Folder) -> None:
    """Delete folder, nested subfolders, and documents inside them."""
    folder_id = folder.id
    children = list_folders(db, user, parent_id=folder_id)
    for child in children:
        delete_folder(db, user, child)

    documents = document_service.list_documents(db, user, folder_id=folder_id)
    for document in documents:
        document_service.delete_document(db, user, document)

    fresh = get_user_folder(db, user, folder_id)
    if fresh is None:
        return
    db.delete(fresh)
    db.commit()
