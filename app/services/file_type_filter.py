from __future__ import annotations

from app.models.document import Document
from app.services import preview_service

# UI / query values for the All Types filter.
TYPE_FILTER_OPTIONS: list[dict[str, str]] = [
    {"value": "all", "label": "All Types"},
    {"value": "docx", "label": "Word (DOCX)"},
    {"value": "pdf", "label": "PDF"},
    {"value": "excel", "label": "Excel"},
    {"value": "images", "label": "Images"},
    {"value": "ppt", "label": "PowerPoint"},
    {"value": "video", "label": "Video"},
    {"value": "txt", "label": "Text (TXT)"},
    {"value": "other", "label": "Other"},
]

_TYPE_TO_KINDS: dict[str, set[str]] = {
    "docx": {"docx"},
    "pdf": {"pdf"},
    "excel": {"xlsx"},
    "images": {"image"},
    "ppt": {"pptx"},
    "video": {"video"},
    "txt": {"txt"},
}

_KNOWN_KINDS = {"image", "pdf", "docx", "xlsx", "pptx", "txt", "video"}


def normalize_type_filter(raw: str | None) -> str:
    key = (raw or "all").strip().lower()
    aliases = {
        "": "all",
        "all": "all",
        "image": "images",
        "img": "images",
        "xlsx": "excel",
        "xls": "excel",
        "pptx": "ppt",
        "powerpoint": "ppt",
        "word": "docx",
        "doc": "docx",
        "text": "txt",
        "mp4": "video",
        "mov": "video",
        "mkv": "video",
        "webm": "video",
        "avi": "video",
    }
    key = aliases.get(key, key)
    valid = {opt["value"] for opt in TYPE_FILTER_OPTIONS}
    return key if key in valid else "all"


def type_filter_label(type_key: str | None) -> str:
    key = normalize_type_filter(type_key)
    for opt in TYPE_FILTER_OPTIONS:
        if opt["value"] == key:
            return opt["label"]
    return "All Types"


def matches_type_filter(document: Document, type_key: str | None) -> bool:
    key = normalize_type_filter(type_key)
    if key == "all":
        return True
    kind = preview_service.preview_kind(document)
    if key == "other":
        return kind not in _KNOWN_KINDS
    kinds = _TYPE_TO_KINDS.get(key)
    return bool(kinds) and kind in kinds


def filter_documents_by_type(
    documents: list[Document],
    type_key: str | None,
) -> list[Document]:
    key = normalize_type_filter(type_key)
    if key == "all":
        return documents
    return [doc for doc in documents if matches_type_filter(doc, key)]
