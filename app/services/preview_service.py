from __future__ import annotations

import html
import io
from pathlib import Path

from PIL import Image, ImageOps
from fastapi.responses import HTMLResponse, Response, StreamingResponse

from app.models.document import Document


IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".tiff", ".tif", ".webp", ".avif", ".gif", ".bmp"}
PDF_EXTS = {".pdf"}
DOCX_EXTS = {".docx"}
XLSX_EXTS = {".xlsx"}
PPTX_EXTS = {".pptx"}
TEXT_PREVIEW_KINDS = {"docx", "xlsx", "pptx"}


def extension_of(document: Document) -> str:
    return Path(document.original_filename).suffix.lower()


def preview_kind(document: Document) -> str:
    ext = extension_of(document)
    if ext in IMAGE_EXTS:
        return "image"
    if ext in PDF_EXTS:
        return "pdf"
    if ext in DOCX_EXTS:
        return "docx"
    if ext in XLSX_EXTS:
        return "xlsx"
    if ext in PPTX_EXTS:
        return "pptx"
    return "unknown"


def image_preview_jpeg(path: Path, max_side: int = 2000) -> bytes:
    """Decode any Pillow-supported image (including mislabeled AVIF) to JPEG bytes."""
    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "P"):
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.getchannel("A"))
            rgb = background
        else:
            rgb = img.convert("RGB")

        width, height = rgb.size
        longest = max(width, height)
        if longest > max_side:
            scale = max_side / float(longest)
            rgb = rgb.resize(
                (max(1, int(width * scale)), max(1, int(height * scale))),
                Image.Resampling.BILINEAR,
            )

        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=90, optimize=True)
        return buf.getvalue()


def _lines_to_html(lines: list[str]) -> str:
    if not lines:
        return "<p class='muted'>(This document has no visible text.)</p>"
    parts: list[str] = []
    for line in lines:
        escaped = html.escape(line).replace("\n", "<br>")
        if line.startswith("[Sheet]") or line.startswith("[Slide "):
            parts.append(f"<h3>{escaped}</h3>")
        else:
            parts.append(f"<p>{escaped}</p>")
    return "\n".join(parts)


def docx_preview_html(path: Path) -> str:
    from app.services.docx_text import extract_docx_lines

    return _lines_to_html(extract_docx_lines(path))


def xlsx_preview_html(path: Path) -> str:
    from app.services.office_text import extract_xlsx_lines

    return _lines_to_html(extract_xlsx_lines(path))


def pptx_preview_html(path: Path) -> str:
    from app.services.office_text import extract_pptx_lines

    return _lines_to_html(extract_pptx_lines(path))


def office_preview_html(path: Path, kind: str) -> str:
    if kind == "docx":
        return docx_preview_html(path)
    if kind == "xlsx":
        return xlsx_preview_html(path)
    if kind == "pptx":
        return pptx_preview_html(path)
    raise ValueError(f"No HTML preview for kind: {kind}")


def build_image_response(path: Path) -> Response:
    data = image_preview_jpeg(path)
    return Response(content=data, media_type="image/jpeg")


def build_pdf_response(path: Path, filename: str) -> StreamingResponse:
    def iterator():
        with path.open("rb") as fh:
            while True:
                chunk = fh.read(1024 * 64)
                if not chunk:
                    break
                yield chunk

    return StreamingResponse(
        iterator(),
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


def build_office_preview_response(path: Path, kind: str) -> HTMLResponse:
    body = office_preview_html(path, kind)
    return HTMLResponse(content=body)


def build_docx_preview_response(path: Path) -> HTMLResponse:
    return build_office_preview_response(path, "docx")
