from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, joinedload

from app.models.document import Document, DocumentPage, DocumentStatus
from app.models.share import DocumentShare, ShareComment
from app.models.user import User
from app.services import document_service, preview_service
from app.services.dashboard_stats import extension_of, format_bytes, kind_label


class ShareServiceError(Exception):
    pass


def user_initials(user: User) -> str:
    name = (user.username or user.email or "?").strip()
    parts = re.split(r"[\s._-]+", name)
    letters = [p[0] for p in parts if p]
    if len(letters) >= 2:
        return (letters[0] + letters[1]).upper()
    return name[:2].upper() if name else "?"


def user_public_dict(user: User) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "initials": user_initials(user),
        "avatar_path": user.avatar_path,
    }


def suggest_users(db: Session, current_user: User, query: str, limit: int = 8) -> list[dict]:
    q = (query or "").strip()
    if len(q) < 1:
        return []

    term = f"%{q}%"
    users = (
        db.query(User)
        .filter(
            User.id != current_user.id,
            or_(User.username.ilike(term), User.email.ilike(term)),
        )
        .order_by(User.username.asc())
        .limit(limit)
        .all()
    )
    return [user_public_dict(u) for u in users]


def get_share_for_recipient(
    db: Session, user: User, document_id: int
) -> DocumentShare | None:
    return (
        db.query(DocumentShare)
        .options(
            joinedload(DocumentShare.document).joinedload(Document.owner),
            joinedload(DocumentShare.shared_by),
        )
        .filter(
            DocumentShare.document_id == document_id,
            DocumentShare.shared_with_user_id == user.id,
        )
        .first()
    )


def user_can_access_document(db: Session, user: User, document_id: int) -> Document | None:
    owned = document_service.get_user_document(db, user, document_id)
    if owned is not None:
        return owned
    share = get_share_for_recipient(db, user, document_id)
    if share is None or share.document is None:
        return None
    if share.document.deleted_at is not None:
        return None
    return share.document


def user_can_comment(db: Session, user: User, document_id: int) -> Document | None:
    return user_can_access_document(db, user, document_id)


def share_document(
    db: Session,
    owner: User,
    document_id: int,
    recipient_ids: list[int],
    message: str | None = None,
) -> list[DocumentShare]:
    document = document_service.get_user_document(db, owner, document_id)
    if document is None:
        raise ShareServiceError("Document not found.")

    unique_ids = []
    seen: set[int] = set()
    for rid in recipient_ids:
        try:
            uid = int(rid)
        except (TypeError, ValueError):
            continue
        if uid == owner.id or uid in seen:
            continue
        seen.add(uid)
        unique_ids.append(uid)

    if not unique_ids:
        raise ShareServiceError("Select at least one user to share with.")

    recipients = db.query(User).filter(User.id.in_(unique_ids)).all()
    found = {u.id: u for u in recipients}
    missing = [uid for uid in unique_ids if uid not in found]
    if missing:
        raise ShareServiceError("One or more selected users were not found.")

    note = (message or "").strip() or None
    if note and len(note) > 2000:
        raise ShareServiceError("Share message is too long.")

    created: list[DocumentShare] = []
    for uid in unique_ids:
        existing = (
            db.query(DocumentShare)
            .filter(
                DocumentShare.document_id == document.id,
                DocumentShare.shared_with_user_id == uid,
            )
            .first()
        )
        if existing:
            if note:
                existing.message = note
            existing.shared_by_user_id = owner.id
            existing.is_read = False
            existing.created_at = datetime.now(timezone.utc)
            created.append(existing)
            continue
        share = DocumentShare(
            document_id=document.id,
            shared_by_user_id=owner.id,
            shared_with_user_id=uid,
            message=note,
            is_read=False,
        )
        db.add(share)
        created.append(share)

    db.commit()
    for share in created:
        db.refresh(share)
    return created


def list_shares_for_document(db: Session, owner: User, document_id: int) -> list[dict]:
    document = document_service.get_user_document(db, owner, document_id)
    if document is None:
        return []
    shares = (
        db.query(DocumentShare)
        .options(joinedload(DocumentShare.shared_with))
        .filter(DocumentShare.document_id == document.id)
        .order_by(DocumentShare.created_at.desc())
        .all()
    )
    return [
        {
            "id": share.id,
            "recipient": user_public_dict(share.shared_with),
            "message": share.message,
            "created_at": share.created_at.isoformat() if share.created_at else None,
        }
        for share in shares
    ]


def revoke_share(db: Session, owner: User, share_id: int) -> bool:
    share = (
        db.query(DocumentShare)
        .join(Document, Document.id == DocumentShare.document_id)
        .filter(DocumentShare.id == share_id, Document.user_id == owner.id)
        .first()
    )
    if share is None:
        return False
    db.delete(share)
    db.commit()
    return True


def list_shared_with_me(db: Session, user: User) -> list[DocumentShare]:
    return (
        db.query(DocumentShare)
        .join(Document, Document.id == DocumentShare.document_id)
        .options(
            joinedload(DocumentShare.document).joinedload(Document.owner),
            joinedload(DocumentShare.shared_by),
        )
        .filter(
            DocumentShare.shared_with_user_id == user.id,
            Document.deleted_at.is_(None),
        )
        .order_by(DocumentShare.created_at.desc())
        .all()
    )


def search_shared_with_me(db: Session, user: User, query: str) -> list[DocumentShare]:
    q = (query or "").strip()
    if not q:
        return list_shared_with_me(db, user)

    term = f"%{q}%"
    return (
        db.query(DocumentShare)
        .join(Document, Document.id == DocumentShare.document_id)
        .outerjoin(User, User.id == DocumentShare.shared_by_user_id)
        .options(
            joinedload(DocumentShare.document).joinedload(Document.owner),
            joinedload(DocumentShare.shared_by),
        )
        .filter(
            DocumentShare.shared_with_user_id == user.id,
            Document.deleted_at.is_(None),
            or_(
                Document.original_filename.ilike(term),
                User.username.ilike(term),
                User.email.ilike(term),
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
        .order_by(DocumentShare.created_at.desc())
        .all()
    )


def search_shared_suggestions(
    db: Session,
    user: User,
    query: str,
    limit: int = 10,
    type_filter: str | None = None,
) -> list[dict]:
    from app.services.file_type_filter import matches_type_filter

    q = (query or "").strip()
    if len(q) < 1:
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
            {"label": label, "value": value, "kind": kind, "document_id": doc_id}
        )

    shares = list_shared_with_me(db, user)
    for share in shares:
        doc = share.document
        if doc is None or not matches_type_filter(doc, type_filter):
            continue
        name = doc.original_filename or ""
        add(name, name, "file", doc.id)
        if preview_service.preview_kind(doc) == "video":
            continue
        if share.shared_by:
            add(share.shared_by.username, share.shared_by.username, "keyword", doc.id)

    term = f"%{q}%"
    pages = (
        db.query(DocumentPage, Document)
        .join(Document, Document.id == DocumentPage.document_id)
        .join(DocumentShare, DocumentShare.document_id == Document.id)
        .filter(
            DocumentShare.shared_with_user_id == user.id,
            Document.deleted_at.is_(None),
            Document.status == DocumentStatus.READY.value,
            DocumentPage.content.ilike(term),
        )
        .limit(40)
        .all()
    )
    for page, doc in pages:
        if not matches_type_filter(doc, type_filter):
            continue
        if preview_service.preview_kind(doc) == "video":
            continue
        for hit in document_service._content_keyword_hits(page.content or "", q, limit=2):
            add(hit, hit, "content", doc.id)
            add(doc.original_filename, doc.original_filename, "file", doc.id)
        if len(suggestions) >= limit * 4:
            break

    kind_rank = {"file": 0, "content": 1, "keyword": 2}
    suggestions.sort(key=lambda item: (kind_rank.get(item["kind"], 9), item["label"].lower()))
    return suggestions[:limit]


def people_who_shared_with_me(db: Session, user: User) -> list[dict]:
    rows = (
        db.query(
            User,
            func.count(DocumentShare.id).label("share_count"),
            func.max(DocumentShare.created_at).label("last_shared_at"),
        )
        .join(DocumentShare, DocumentShare.shared_by_user_id == User.id)
        .filter(DocumentShare.shared_with_user_id == user.id)
        .group_by(User.id)
        .order_by(func.max(DocumentShare.created_at).desc())
        .all()
    )
    people = []
    for sharer, count, last_at in rows:
        item = user_public_dict(sharer)
        item["share_count"] = int(count or 0)
        item["last_shared_label"] = (
            last_at.strftime("%b %d, %Y") if last_at is not None else "—"
        )
        people.append(item)
    return people


def build_shared_rows(shares: list[DocumentShare]) -> list[dict]:
    rows: list[dict] = []
    for share in shares:
        doc = share.document
        kind = preview_service.preview_kind(doc)
        ext = extension_of(doc)
        sharer = share.shared_by or getattr(doc, "owner", None)
        rows.append(
            {
                "item_type": "document",
                "id": doc.id,
                "share_id": share.id,
                "name": doc.original_filename,
                "ext": ext,
                "kind": kind,
                "kind_label": kind_label(kind),
                "status": doc.status,
                "size_label": format_bytes(doc.file_size or 0),
                "shared_label": (
                    share.created_at.strftime("%b %d, %Y %I:%M %p")
                    if share.created_at
                    else "—"
                ),
                "shared_by": user_public_dict(sharer) if sharer else {
                    "id": 0,
                    "username": "Unknown",
                    "email": "",
                    "initials": "?",
                    "avatar_path": None,
                },
                "message": share.message or "",
            }
        )
    return rows


def build_shared_stats(shares: list[DocumentShare]) -> dict:
    docs = [s.document for s in shares]
    people = {s.shared_by_user_id for s in shares}
    types = {Path(d.original_filename).suffix.lower().lstrip(".") or "file" for d in docs}
    used = sum(int(d.file_size or 0) for d in docs)
    return {
        "total_shared": len(shares),
        "people_count": len(people),
        "file_types": len(types),
        "storage_label": format_bytes(used),
    }


def list_comments(db: Session, user: User, document_id: int) -> list[dict]:
    document = user_can_comment(db, user, document_id)
    if document is None:
        raise ShareServiceError("Document not found.")

    comments = (
        db.query(ShareComment)
        .options(joinedload(ShareComment.author))
        .filter(ShareComment.document_id == document.id)
        .order_by(ShareComment.created_at.asc())
        .all()
    )
    return [
        {
            "id": c.id,
            "body": c.body,
            "created_at": c.created_at.isoformat() if c.created_at else None,
            "created_label": (
                c.created_at.strftime("%b %d, %Y %I:%M %p") if c.created_at else "—"
            ),
            "author": user_public_dict(c.author),
            "is_mine": c.user_id == user.id,
            "is_owner": c.user_id == document.user_id,
        }
        for c in comments
    ]


def add_comment(db: Session, user: User, document_id: int, body: str) -> dict:
    document = user_can_comment(db, user, document_id)
    if document is None:
        raise ShareServiceError("Document not found.")

    text = (body or "").strip()
    if not text:
        raise ShareServiceError("Comment cannot be empty.")
    if len(text) > 4000:
        raise ShareServiceError("Comment is too long.")

    comment = ShareComment(document_id=document.id, user_id=user.id, body=text)
    db.add(comment)
    db.commit()
    db.refresh(comment)
    return {
        "id": comment.id,
        "body": comment.body,
        "created_at": comment.created_at.isoformat() if comment.created_at else None,
        "created_label": (
            comment.created_at.strftime("%b %d, %Y %I:%M %p")
            if comment.created_at
            else "—"
        ),
        "author": user_public_dict(user),
        "is_mine": True,
        "is_owner": user.id == document.user_id,
    }


def _relative_time(value: datetime | None) -> str:
    if value is None:
        return "Just now"
    created = value
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    now = datetime.now(timezone.utc)
    seconds = int(max(0, (now - created).total_seconds()))
    if seconds < 60:
        return "Just now"
    minutes = seconds // 60
    if minutes < 60:
        return f"{minutes} minute{'s' if minutes != 1 else ''} ago"
    hours = minutes // 60
    if hours < 24:
        return f"{hours} hour{'s' if hours != 1 else ''} ago"
    days = hours // 24
    if days == 1:
        return "Yesterday"
    if days < 7:
        return f"{days} days ago"
    return created.strftime("%b %d, %Y")


def unread_share_count(db: Session, user: User) -> int:
    return (
        db.query(func.count(DocumentShare.id))
        .filter(
            DocumentShare.shared_with_user_id == user.id,
            DocumentShare.is_read.is_(False),
        )
        .scalar()
        or 0
    )


def list_share_notifications(
    db: Session,
    user: User,
    *,
    unread_only: bool = True,
    limit: int = 20,
) -> list[dict]:
    query = (
        db.query(DocumentShare)
        .options(
            joinedload(DocumentShare.document),
            joinedload(DocumentShare.shared_by),
        )
        .filter(DocumentShare.shared_with_user_id == user.id)
    )
    if unread_only:
        query = query.filter(DocumentShare.is_read.is_(False))
    shares = query.order_by(DocumentShare.created_at.desc()).limit(limit).all()

    items: list[dict] = []
    for share in shares:
        sharer = share.shared_by
        doc = share.document
        filename = doc.original_filename if doc else "a file"
        avatar_tone = (sharer.id % 4) if sharer else 0
        items.append(
            {
                "id": share.id,
                "document_id": share.document_id,
                "filename": filename,
                "message": share.message or "",
                "is_read": bool(share.is_read),
                "created_at": share.created_at.isoformat() if share.created_at else None,
                "time_label": _relative_time(share.created_at),
                "shared_by": user_public_dict(sharer) if sharer else {
                    "id": 0,
                    "username": "Someone",
                    "email": "",
                    "initials": "?",
                    "avatar_path": None,
                },
                "avatar_tone": avatar_tone,
            }
        )
    return items


def mark_share_notifications_read(db: Session, user: User) -> int:
    shares = (
        db.query(DocumentShare)
        .filter(
            DocumentShare.shared_with_user_id == user.id,
            DocumentShare.is_read.is_(False),
        )
        .all()
    )
    if not shares:
        return 0
    for share in shares:
        share.is_read = True
    db.commit()
    return len(shares)
