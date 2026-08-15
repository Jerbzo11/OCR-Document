from __future__ import annotations

import html
import io
from pathlib import Path

from PIL import Image, ImageOps
from fastapi.responses import FileResponse, HTMLResponse, Response, StreamingResponse

from app.models.document import Document


IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".tiff", ".tif", ".webp", ".avif", ".gif", ".bmp"}
PDF_EXTS = {".pdf"}
DOCX_EXTS = {".docx"}
XLSX_EXTS = {".xlsx"}
PPTX_EXTS = {".pptx"}
TXT_EXTS = {".txt"}
VIDEO_EXTS = {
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
}
VIDEO_MIME = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".m4v": "video/x-m4v",
    ".wmv": "video/x-ms-wmv",
    ".mpeg": "video/mpeg",
    ".mpg": "video/mpeg",
    ".3gp": "video/3gpp",
}
TEXT_PREVIEW_KINDS = {"docx", "xlsx", "pptx", "txt"}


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
    if ext in TXT_EXTS:
        return "txt"
    if ext in VIDEO_EXTS:
        return "video"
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


def docx_preview_html(path: Path, indexed_text: str | None = None) -> str:
    from app.services.docx_text import docx_to_editor_html, html_to_text

    visual = docx_to_editor_html(path)
    visible = html_to_text(visual).strip()
    parts = [visual]

    indexed = (indexed_text or "").strip()
    if indexed and (len(visible) < 20 or indexed.lower() not in visible.lower()):
        # Show searchable/OCR text when the visual conversion is mostly images.
        if len(visible) < 20:
            escaped = html.escape(indexed).replace("\n", "<br>")
            parts.append(
                "<div class='docx-indexed-text'>"
                "<h3>Extracted text</h3>"
                f"<p>{escaped}</p>"
                "</div>"
            )

    if len(visible) < 8 and "<img" in visual and not indexed:
        parts.append(
            "<p class='docx-preview-note'>"
            "This Word file mainly contains image(s) and no text was found inside. "
            "If content disappeared after Edit/Save, re-upload the original Word file."
            "</p>"
        )
    return "\n".join(parts)


def xlsx_preview_html(path: Path) -> str:
    from app.services.xlsx_preview import build_xlsx_grid_html

    try:
        return build_xlsx_grid_html(path)
    except Exception:
        from app.services.office_text import extract_xlsx_lines

        return _lines_to_html(extract_xlsx_lines(path))


def pptx_preview_html(path: Path) -> str:
    from app.services.office_text import extract_pptx_lines

    return _lines_to_html(extract_pptx_lines(path))


def txt_preview_html(path: Path) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines() or [""]
    return _lines_to_html(lines)


def office_preview_html(
    path: Path, kind: str, indexed_text: str | None = None
) -> str:
    if kind == "docx":
        return docx_preview_html(path, indexed_text=indexed_text)
    if kind == "xlsx":
        return xlsx_preview_html(path)
    if kind == "pptx":
        return pptx_preview_html(path)
    if kind == "txt":
        return txt_preview_html(path)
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


def build_video_response(path: Path, filename: str) -> FileResponse:
    ext = path.suffix.lower()
    mime = VIDEO_MIME.get(ext) or "application/octet-stream"
    return FileResponse(
        path,
        media_type=mime,
        filename=filename,
        content_disposition_type="inline",
    )


def build_office_preview_response(
    path: Path,
    kind: str,
    indexed_text: str | None = None,
) -> HTMLResponse:
    body = office_preview_html(path, kind, indexed_text=indexed_text)
    if kind == "docx":
        # Fragment (not full HTML doc) so dashboard can inject via innerHTML
        # and still show embedded pictures from the edited .docx.
        wrapped = (
            "<style>"
            ".docx-preview{font:15px/1.55 DM Sans,Segoe UI,sans-serif;color:#111;}"
            ".docx-preview img,.docx-preview .oe-inline-img{max-width:100%;height:auto;"
            "display:block;margin:.75rem auto;}"
            ".docx-preview table{border-collapse:collapse;width:100%;margin:.6rem 0;}"
            ".docx-preview td,.docx-preview th{border:1px solid #cbd5e1;padding:.3rem .45rem;vertical-align:top;}"
            ".docx-preview h1{font-size:1.6rem;} .docx-preview h2{font-size:1.3rem;} .docx-preview h3{font-size:1.1rem;}"
            ".docx-preview p{margin:.45rem 0;}"
            ".docx-preview .oe-text-hl{padding:0 .05em;border-radius:2px;}"
            ".docx-preview .oe-font-color{}"
            ".docx-preview .oe-textbox{margin:.5rem 0;padding:.35rem .5rem;"
            "border:1px dashed #cbd5e1;border-radius:4px;}"
            ".docx-preview .docx-indexed-text{margin-top:1rem;padding:0.85rem 1rem;"
            "background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;}"
            ".docx-preview .docx-indexed-text h3{margin:0 0 .5rem;font-size:0.95rem;color:#475569;}"
            ".docx-preview .docx-preview-note{margin-top:1rem;padding:0.75rem 0.9rem;"
            "background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;color:#9a3412;}"
            ".docx-preview strong{font-weight:700;} .docx-preview em{font-style:italic;}"
            ".docx-preview [style*='text-align:center']{text-align:center;}"
            "</style>"
            f"<div class='docx-preview'>{body}</div>"
        )
        return HTMLResponse(content=wrapped)
    return HTMLResponse(content=body)


def build_docx_preview_response(path: Path) -> HTMLResponse:
    return build_office_preview_response(path, "docx")
