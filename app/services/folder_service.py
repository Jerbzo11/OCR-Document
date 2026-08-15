from __future__ import annotations

import re
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.folder import Folder
from app.models.user import User
from app.services import document_service
from app.services.document_service import DocumentServiceError

_TRASH_NAME_RE = re.compile(r"__trash_\d+$")


def folder_display_name(name: str) -> str:
    """Strip internal trash suffix used to free the unique name slot."""
    return _TRASH_NAME_RE.sub("", name or "") or (name or "Folder")


def _sanitize_folder_name(name: str) -> str:
    cleaned = re.sub(r"[\\/:*?\"<>|]+", "", (name or "")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:255]


def get_user_folder(
    db: Session,
    user: User,
    folder_id: int,
    *,
    include_trashed: bool = False,
) -> Folder | None:
    query = db.query(Folder).filter(Folder.id == folder_id, Folder.user_id == user.id)
    if not include_trashed:
        query = query.filter(Folder.deleted_at.is_(None))
    return query.first()


def list_folders(
    db: Session,
    user: User,
    parent_id: int | None = None,
    *,
    trashed_only: bool = False,
) -> list[Folder]:
    query = db.query(Folder).filter(Folder.user_id == user.id)
    if trashed_only:
        query = query.filter(Folder.deleted_at.is_not(None))
    else:
        query = query.filter(Folder.deleted_at.is_(None))
    if parent_id is None:
        query = query.filter(Folder.parent_id.is_(None))
    else:
        query = query.filter(Folder.parent_id == parent_id)
    return query.order_by(Folder.name.asc()).all()


def folder_tree_ids(db: Session, user: User, folder_id: int) -> list[int]:
    """The folder and all nested subfolders the user owns (not trashed)."""
    root = get_user_folder(db, user, folder_id)
    if root is None:
        return []
    ids = [root.id]
    queue = [root.id]
    while queue:
        parent_id = queue.pop()
        children = (
            db.query(Folder.id)
            .filter(
                Folder.user_id == user.id,
                Folder.parent_id == parent_id,
                Folder.deleted_at.is_(None),
            )
            .all()
        )
        for (child_id,) in children:
            ids.append(child_id)
            queue.append(child_id)
    return ids


def list_trash_folders(db: Session, user: User) -> list[Folder]:
    """Top-level trashed folders (parent not also in trash)."""
    folders = (
        db.query(Folder)
        .filter(Folder.user_id == user.id, Folder.deleted_at.is_not(None))
        .order_by(Folder.deleted_at.desc())
        .all()
    )
    result: list[Folder] = []
    for folder in folders:
        if folder.parent_id is None:
            result.append(folder)
            continue
        parent = get_user_folder(db, user, folder.parent_id, include_trashed=True)
        if parent is None or parent.deleted_at is None:
            result.append(folder)
    return result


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
            Folder.deleted_at.is_(None),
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
            Folder.deleted_at.is_(None),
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
        crumbs.append({"id": item.id, "name": folder_display_name(item.name)})
    return crumbs


def soft_delete_folder(db: Session, user: User, folder: Folder) -> None:
    """Move folder and all nested content to Trash."""
    now = datetime.now(timezone.utc)

    def mark(target: Folder) -> None:
        # Include already-active children only; nested soft-delete is recursive.
        children = (
            db.query(Folder)
            .filter(
                Folder.user_id == user.id,
                Folder.parent_id == target.id,
                Folder.deleted_at.is_(None),
            )
            .all()
        )
        for child in children:
            mark(child)

        documents = document_service.list_documents(db, user, folder_id=target.id)
        for document in documents:
            if document.deleted_at is None:
                document.deleted_at = now

        if target.deleted_at is None:
            target.deleted_at = now
            display = folder_display_name(target.name)
            target.name = f"{display}__trash_{target.id}"

    mark(folder)
    db.commit()


def _unique_active_folder_name(
    db: Session,
    user: User,
    parent_id: int | None,
    desired: str,
) -> str:
    base = (desired or "Folder").strip()[:255] or "Folder"
    candidate = base
    n = 2
    while True:
        existing = (
            db.query(Folder)
            .filter(
                Folder.user_id == user.id,
                Folder.parent_id == parent_id
                if parent_id is not None
                else Folder.parent_id.is_(None),
                Folder.name == candidate,
                Folder.deleted_at.is_(None),
            )
            .first()
        )
        if existing is None:
            return candidate
        suffix = f" ({n})"
        candidate = base[: max(1, 255 - len(suffix))] + suffix
        n += 1


def restore_folder(db: Session, user: User, folder: Folder) -> None:
    """Restore a trashed folder and nested content back into My Documents."""
    from app.models.document import Document

    if folder.user_id != user.id or folder.deleted_at is None:
        return

    root_id = folder.id

    def restore_node(target: Folder) -> None:
        if target.id == root_id and target.parent_id is not None:
            parent = get_user_folder(db, user, target.parent_id, include_trashed=True)
            if parent is None or parent.deleted_at is not None:
                target.parent_id = None

        display = folder_display_name(target.name)
        target.name = _unique_active_folder_name(db, user, target.parent_id, display)
        target.deleted_at = None

        documents = (
            db.query(Document)
            .filter(
                Document.user_id == user.id,
                Document.folder_id == target.id,
                Document.deleted_at.is_not(None),
            )
            .all()
        )
        for document in documents:
            document.deleted_at = None

        children = (
            db.query(Folder)
            .filter(
                Folder.user_id == user.id,
                Folder.parent_id == target.id,
                Folder.deleted_at.is_not(None),
            )
            .all()
        )
        for child in children:
            restore_node(child)

    restore_node(folder)
    db.commit()


def delete_folder(db: Session, user: User, folder: Folder) -> None:
    """Permanently delete folder, nested subfolders, and documents inside them."""
    from app.models.document import Document

    folder_id = folder.id
    children = (
        db.query(Folder)
        .filter(Folder.user_id == user.id, Folder.parent_id == folder_id)
        .all()
    )
    for child in children:
        delete_folder(db, user, child)

    documents = (
        db.query(Document)
        .filter(Document.user_id == user.id, Document.folder_id == folder_id)
        .all()
    )
    for document in documents:
        document_service.delete_document(db, user, document)

    fresh = get_user_folder(db, user, folder_id, include_trashed=True)
    if fresh is None:
        return
    db.delete(fresh)
    db.commit()
