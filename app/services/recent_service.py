from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, joinedload

from app.models.document import Document, DocumentPage, DocumentStatus
from app.models.recent import DocumentOpen
from app.models.share import DocumentShare
from app.models.user import User
from app.services import document_service, preview_service, share_service
from app.services.dashboard_stats import extension_of, format_bytes, kind_label
from app.services.share_service import _relative_time, user_public_dict


def record_document_open(db: Session, user: User, document_id: int) -> DocumentOpen | None:
    """Record an open/preview for any document the user can access (owned or shared)."""
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        return None

    existing = (
        db.query(DocumentOpen)
        .filter(
            DocumentOpen.user_id == user.id,
            DocumentOpen.document_id == document.id,
        )
        .first()
    )
    now = datetime.now(timezone.utc)
    if existing:
        existing.opened_at = now
        db.commit()
        db.refresh(existing)
        return existing

    row = DocumentOpen(user_id=user.id, document_id=document.id, opened_at=now)
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def _accessible_document_ids(db: Session, user: User):
    owned_ids = db.query(Document.id).filter(Document.user_id == user.id)
    shared_ids = db.query(DocumentShare.document_id).filter(
        DocumentShare.shared_with_user_id == user.id
    )
    return owned_ids.union(shared_ids)


def list_recent_opens(
    db: Session,
    user: User,
    *,
    query: str | None = None,
    limit: int = 100,
) -> list[DocumentOpen]:
    accessible = _accessible_document_ids(db, user)
    q = (
        db.query(DocumentOpen)
        .join(Document, Document.id == DocumentOpen.document_id)
        .options(
            joinedload(DocumentOpen.document).joinedload(Document.folder),
            joinedload(DocumentOpen.document).joinedload(Document.owner),
            joinedload(DocumentOpen.user),
        )
        .filter(
            DocumentOpen.user_id == user.id,
            DocumentOpen.document_id.in_(accessible),
        )
    )

    term = (query or "").strip()
    if term:
        like = f"%{term}%"
        q = q.filter(
            or_(
                Document.original_filename.ilike(like),
                and_(
                    Document.status == DocumentStatus.READY.value,
                    Document.id.in_(
                        db.query(DocumentPage.document_id)
                        .filter(DocumentPage.content.ilike(like))
                        .distinct()
                    ),
                ),
            )
        )

    return q.order_by(DocumentOpen.opened_at.desc()).limit(limit).all()


def search_recent_suggestions(db: Session, user: User, query: str, limit: int = 10) -> list[dict]:
    q = (query or "").strip()
    if len(q) < 1:
        return []
    opens = list_recent_opens(db, user, query=q, limit=40)
    suggestions: list[dict] = []
    seen: set[str] = set()
    q_lower = q.lower()
    for item in opens:
        doc = item.document
        name = doc.original_filename or ""
        key = name.lower()
        if key in seen or q_lower not in name.lower():
            continue
        seen.add(key)
        suggestions.append(
            {
                "label": name,
                "value": name,
                "kind": "file",
                "document_id": doc.id,
            }
        )
        if len(suggestions) >= limit:
            break
    return suggestions


def build_recent_rows(opens: list[DocumentOpen], user: User) -> list[dict]:
    rows: list[dict] = []
    for item in opens:
        doc = item.document
        if doc is None:
            continue
        kind = preview_service.preview_kind(doc)
        ext = extension_of(doc)
        is_owner = doc.user_id == user.id
        folder = doc.folder if is_owner else None
        if is_owner:
            location = folder.name if folder is not None else "My Documents"
            location_href = f"/dashboard?folder={folder.id}" if folder is not None else "/dashboard"
        else:
            location = "Shared with me"
            location_href = "/shared"

        opened_at = item.opened_at
        opener = item.user or user
        type_badge = (ext or kind or "file").upper()
        rows.append(
            {
                "item_type": "document",
                "id": doc.id,
                "name": doc.original_filename,
                "ext": ext,
                "kind": kind,
                "kind_label": kind_label(kind),
                "type_badge": type_badge,
                "status": doc.status,
                "is_favorite": bool(getattr(doc, "is_favorite", False)) if is_owner else False,
                "show_favorite": is_owner,
                "size_label": format_bytes(doc.file_size or 0),
                "opened_by": user_public_dict(opener),
                "opened_relative": _relative_time(opened_at),
                "opened_label": (
                    opened_at.strftime("%b %d, %Y %I:%M %p") if opened_at else "—"
                ),
                "location": location,
                "location_href": location_href,
                "folder_id": folder.id if folder is not None else None,
                "is_owner": is_owner,
                "can_share": is_owner,
                "can_delete": is_owner,
                "source": "owned" if is_owner else "shared",
            }
        )
    return rows


def count_user_favorites(db: Session, user: User) -> int:
    return (
        db.query(func.count(Document.id))
        .filter(Document.user_id == user.id, Document.is_favorite.is_(True))
        .scalar()
        or 0
    )


def build_recent_stats(db: Session, opens: list[DocumentOpen], user: User) -> dict:
    now = datetime.now(timezone.utc)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    week_ago = now - timedelta(days=7)

    today_count = 0
    week_count = 0
    shared_viewed = 0
    for item in opens:
        opened = item.opened_at
        if opened is None:
            continue
        if opened.tzinfo is None:
            opened = opened.replace(tzinfo=timezone.utc)
        if opened >= today_start:
            today_count += 1
        if opened >= week_ago:
            week_count += 1
        doc = item.document
        if doc is not None and doc.user_id != user.id:
            shared_viewed += 1

    return {
        "files_opened": len(opens),
        "today": today_count,
        "this_week": week_count,
        "favorites": count_user_favorites(db, user),
        "shared_viewed": shared_viewed,
    }
