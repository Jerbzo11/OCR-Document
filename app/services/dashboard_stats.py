from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.models.document import Document
from app.services import preview_service


STORAGE_QUOTA_BYTES = 5 * 1024 * 1024 * 1024  # 5 GB display quota


def format_bytes(num: int) -> str:
    value = float(num)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(value) < 1024.0 or unit == "TB":
            if unit == "B":
                return f"{int(value)} {unit}"
            return f"{value:.1f} {unit}"
        value /= 1024.0
    return f"{num} B"


def kind_label(kind: str) -> str:
    return {
        "image": "Image",
        "pdf": "PDF",
        "docx": "Document",
        "xlsx": "Spreadsheet",
        "pptx": "Presentation",
        "txt": "Text",
        "video": "Video",
        "unknown": "File",
    }.get(kind, "File")


def extension_of(document: Document) -> str:
    return Path(document.original_filename).suffix.lower().lstrip(".") or "file"


def build_folder_rows(folders: list, username: str) -> list[dict]:
    from app.services.folder_service import folder_display_name

    rows: list[dict] = []
    for folder in folders:
        name = folder_display_name(folder.name)
        deleted_label = None
        if getattr(folder, "deleted_at", None) is not None:
            deleted_label = folder.deleted_at.strftime("%b %d, %Y %I:%M %p")
        rows.append(
            {
                "item_type": "folder",
                "id": folder.id,
                "name": name,
                "ext": "folder",
                "kind": "folder",
                "kind_label": "Folder",
                "status": "ready",
                "is_favorite": False,
                "size_label": "—",
                "uploaded_label": (
                    deleted_label
                    or (
                        folder.created_at.strftime("%b %d, %Y %I:%M %p")
                        if folder.created_at
                        else "—"
                    )
                ),
                "uploaded_by": username,
            }
        )
    return rows


def build_document_rows(documents: list[Document], username: str) -> list[dict]:
    rows: list[dict] = []
    for doc in documents:
        kind = preview_service.preview_kind(doc)
        ext = extension_of(doc)
        when = getattr(doc, "deleted_at", None) or doc.created_at
        rows.append(
            {
                "item_type": "document",
                "id": doc.id,
                "name": doc.original_filename,
                "ext": ext,
                "kind": kind,
                "kind_label": kind_label(kind),
                "status": doc.status,
                "is_favorite": bool(getattr(doc, "is_favorite", False)),
                "size_label": format_bytes(doc.file_size or 0),
                "uploaded_label": (
                    when.strftime("%b %d, %Y %I:%M %p") if when else "—"
                ),
                "uploaded_by": username,
            }
        )
    return rows


def build_trash_stats(folders: list, documents: list[Document]) -> dict:
    total_items = len(folders) + len(documents)
    used = sum(int(doc.file_size or 0) for doc in documents)
    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    recent = 0
    for item in list(folders) + list(documents):
        deleted = getattr(item, "deleted_at", None)
        if deleted is None:
            continue
        if deleted.tzinfo is None:
            deleted = deleted.replace(tzinfo=timezone.utc)
        if deleted >= week_ago:
            recent += 1
    types = {extension_of(doc) for doc in documents}
    if folders:
        types.add("folder")
    return {
        "total_items": total_items,
        "folder_count": len(folders),
        "file_count": len(documents),
        "storage_used_label": format_bytes(used),
        "deleted_recently": recent,
        "file_types": len(types),
    }


def build_dashboard_stats(documents: list[Document]) -> dict:
    total = len(documents)
    used = sum(int(doc.file_size or 0) for doc in documents)
    quota = STORAGE_QUOTA_BYTES
    percent = min(100, int(round((used / quota) * 100))) if quota else 0

    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    recent = 0
    for doc in documents:
        created = doc.created_at
        if created is None:
            continue
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        if created >= week_ago:
            recent += 1

    types = {extension_of(doc) for doc in documents}

    return {
        "total_files": total,
        "storage_used_label": format_bytes(used),
        "storage_quota_label": format_bytes(quota),
        "storage_percent": percent,
        "recent_uploads": recent,
        "file_types": len(types),
    }


def build_favorites_stats(documents: list[Document]) -> dict:
    base = build_dashboard_stats(documents)
    base["total_favorites"] = base["total_files"]
    base["added_recently"] = base["recent_uploads"]
    return base
