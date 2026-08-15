from __future__ import annotations

import tempfile
from pathlib import Path

import pymupdf

from app.database import SessionLocal
from app.models.document import DocumentStatus, ExtractionMethod
from app.services import document_service, ocr_service
from app.services.docx_text import extract_docx_plain_text
from app.services.office_text import extract_pptx_plain_text, extract_xlsx_plain_text


MIN_NATIVE_TEXT_CHARS = 20


def extract_docx(path: Path) -> list[tuple[int, str, str]]:
    content = extract_docx_plain_text(path)
    method = ExtractionMethod.NATIVE.value
    if len(content.strip()) < MIN_NATIVE_TEXT_CHARS:
        ocr_chunks = _ocr_docx_embedded_images(path)
        if ocr_chunks:
            joined = "\n\n".join(ocr_chunks).strip()
            content = f"{content}\n\n{joined}".strip() if content.strip() else joined
            method = ExtractionMethod.OCR.value
    return [(1, content, method)]


def _ocr_docx_embedded_images(path: Path) -> list[str]:
    """OCR pictures inside a .docx when the file has little/no native text."""
    from zipfile import ZipFile

    from PIL import Image

    chunks: list[str] = []
    try:
        with ZipFile(path) as zf:
            media_names = sorted(
                n
                for n in zf.namelist()
                if n.startswith("word/media/")
                and Path(n).suffix.lower()
                in {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".gif", ".webp"}
            )
            for name in media_names:
                raw = zf.read(name)
                suffix = Path(name).suffix.lower() or ".png"
                with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
                    tmp.write(raw)
                    tmp_path = Path(tmp.name)
                try:
                    with Image.open(tmp_path) as img:
                        width, height = img.size
                    # Skip tiny icons/logos; keep page-like pictures.
                    if width < 280 or height < 280 or (width * height) < 120_000:
                        continue
                    text = (ocr_service.ocr_image(str(tmp_path)) or "").strip()
                    if text:
                        chunks.append(text)
                finally:
                    tmp_path.unlink(missing_ok=True)
    except Exception:
        return chunks
    return chunks


def extract_xlsx(path: Path) -> list[tuple[int, str, str]]:
    content = extract_xlsx_plain_text(path)
    return [(1, content, ExtractionMethod.NATIVE.value)]


def extract_pptx(path: Path) -> list[tuple[int, str, str]]:
    content = extract_pptx_plain_text(path)
    return [(1, content, ExtractionMethod.NATIVE.value)]


def extract_image(path: Path) -> list[tuple[int, str, str]]:
    text = ocr_service.ocr_image(str(path))
    return [(1, text, ExtractionMethod.OCR.value)]


def extract_pdf(path: Path) -> list[tuple[int, str, str]]:
    pages: list[tuple[int, str, str]] = []
    with pymupdf.open(str(path)) as pdf:
        for index, page in enumerate(pdf, start=1):
            native = (page.get_text("text") or "").strip()
            if len(native) >= MIN_NATIVE_TEXT_CHARS:
                pages.append((index, native, ExtractionMethod.NATIVE.value))
                continue

            pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
            with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
                tmp_path = Path(tmp.name)
            try:
                pix.save(str(tmp_path))
                text = ocr_service.ocr_image(str(tmp_path))
            finally:
                tmp_path.unlink(missing_ok=True)
            pages.append((index, text, ExtractionMethod.OCR.value))
    return pages


def extract_txt(path: Path) -> list[tuple[int, str, str]]:
    content = path.read_text(encoding="utf-8", errors="replace")
    return [(1, content, ExtractionMethod.NATIVE.value)]


def extract_file(path: Path) -> list[tuple[int, str, str]]:
    ext = path.suffix.lower()
    if ext == ".docx":
        return extract_docx(path)
    if ext == ".xlsx":
        return extract_xlsx(path)
    if ext == ".pptx":
        return extract_pptx(path)
    if ext == ".pdf":
        return extract_pdf(path)
    if ext == ".txt":
        return extract_txt(path)
    if ext in {
        ".mp4",
        ".webm",
        ".mov",
        ".mkv",
        ".avi",
        ".m4v",
        ".wmv",
        ".mpeg",
        ".mpg",
        ".3gp",
    }:
        return [(1, "", ExtractionMethod.NATIVE.value)]
    if ext in {".png", ".jpg", ".jpeg", ".tiff", ".tif"}:
        return extract_image(path)
    raise ValueError(f"Unsupported extension for extraction: {ext}")


def process_document(document_id: int) -> None:
    """Background worker: extract text and update document status."""
    db = SessionLocal()
    try:
        from app.models.document import Document

        document = db.get(Document, document_id)
        if document is None:
            return

        document_service.set_status(db, document_id, DocumentStatus.PROCESSING)
        path = document_service.document_path(document)
        if not path.exists():
            document_service.set_status(
                db,
                document_id,
                DocumentStatus.FAILED,
                error_message="Stored file is missing.",
            )
            return

        pages = extract_file(path)
        document_service.replace_pages(db, document_id, pages)
        document_service.set_status(db, document_id, DocumentStatus.READY)
    except Exception as exc:  # noqa: BLE001 - surface any extraction failure to UI
        db.rollback()
        document_service.set_status(
            db,
            document_id,
            DocumentStatus.FAILED,
            error_message=str(exc),
        )
    finally:
        db.close()
