from __future__ import annotations

import io
import json
from pathlib import Path

import pymupdf
from openpyxl import Workbook, load_workbook
from pptx import Presentation
from pptx.util import Inches, Pt

from app.models.document import Document
from app.services import document_service, preview_service
from app.services.docx_text import docx_to_editor_html, extract_docx_plain_text, html_to_docx_bytes, html_to_text


class EditorServiceError(Exception):
    pass


def _path(document: Document) -> Path:
    return document_service.document_path(document)


def _html_to_text(html: str) -> str:
    return html_to_text(html)


def get_editor_payload(document: Document) -> dict:
    kind = preview_service.preview_kind(document)
    path = _path(document)
    if not path.exists():
        raise EditorServiceError("File is missing on disk.")

    next_name, next_num = document_service.next_edited_filename(document.original_filename)
    base = {
        "document_id": document.id,
        "kind": kind,
        "filename": document.original_filename,
        "next_filename": next_name,
        "next_version_number": next_num,
        "extension": document_service._extension(document.original_filename),
        "view_url": f"/documents/{document.id}/view",
        "download_url": f"/documents/{document.id}/download",
    }

    if kind == "txt":
        base["text"] = path.read_text(encoding="utf-8", errors="replace")
        return base

    if kind == "docx":
        html = docx_to_editor_html(path)
        base["html"] = html
        base["text"] = extract_docx_plain_text(path)
        return base

    if kind == "xlsx":
        sheets: dict[str, list[list[str]]] = {}
        wb = load_workbook(path, data_only=False, read_only=True)
        try:
            for name in wb.sheetnames:
                ws = wb[name]
                rows: list[list[str]] = []
                for row in ws.iter_rows(values_only=True):
                    rows.append(["" if cell is None else str(cell) for cell in row])
                if not rows:
                    rows = [[""]]
                sheets[name] = rows
        finally:
            wb.close()
        base["sheets"] = sheets
        base["active_sheet"] = next(iter(sheets))
        return base

    if kind == "pptx":
        slides: list[dict] = []
        prs = Presentation(str(path))
        for index, slide in enumerate(prs.slides, start=1):
            chunks: list[str] = []
            for shape in slide.shapes:
                if getattr(shape, "has_text_frame", False):
                    text = (shape.text_frame.text or "").strip()
                    if text:
                        chunks.append(text)
            slides.append({"index": index, "text": "\n".join(chunks)})
        if not slides:
            slides = [{"index": 1, "text": ""}]
        base["slides"] = slides
        return base

    if kind == "pdf":
        pages: list[dict] = []
        with pymupdf.open(str(path)) as pdf:
            for index, page in enumerate(pdf, start=1):
                pages.append({"index": index, "text": (page.get_text("text") or "").strip()})
        if not pages:
            pages = [{"index": 1, "text": ""}]
        base["pages"] = pages
        return base

    if kind == "image":
        return base

    raise EditorServiceError(f"Editing is not available for this file type ({kind}).")


def _escape_html(value: str) -> str:
    return (
        value.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def build_bytes_from_payload(document: Document, payload: dict) -> tuple[bytes, str]:
    kind = preview_service.preview_kind(document)
    payload_kind = (payload.get("kind") or kind).lower()
    if payload_kind != kind:
        raise EditorServiceError("Editor payload does not match the file type.")

    if kind == "txt":
        text = payload.get("text")
        if text is None:
            raise EditorServiceError("Missing text content.")
        data = str(text).encode("utf-8")
        return data, "text/plain; charset=utf-8"

    if kind == "docx":
        html = payload.get("html")
        if html is None:
            text = payload.get("text")
            if text is None:
                raise EditorServiceError("Missing document content.")
            html = "".join(
                f"<p>{_escape_html(line) if str(line).strip() else '<br>'}</p>"
                for line in str(text).splitlines()
            ) or "<p><br></p>"
        data = html_to_docx_bytes(str(html))
        return data, (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )

    if kind == "xlsx":
        sheets = payload.get("sheets")
        if not isinstance(sheets, dict) or not sheets:
            raise EditorServiceError("Missing spreadsheet data.")
        wb = Workbook()
        # remove default sheet after creating real ones
        default = wb.active
        first = True
        for name, rows in sheets.items():
            title = (str(name) or "Sheet")[:31]
            if first:
                ws = default
                ws.title = title
                first = False
            else:
                ws = wb.create_sheet(title=title)
            if not isinstance(rows, list) or not rows:
                rows = [[""]]
            for r_idx, row in enumerate(rows, start=1):
                if not isinstance(row, list):
                    row = [row]
                for c_idx, cell in enumerate(row, start=1):
                    ws.cell(row=r_idx, column=c_idx, value="" if cell is None else cell)
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue(), (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )

    if kind == "pptx":
        slides = payload.get("slides")
        if not isinstance(slides, list) or not slides:
            raise EditorServiceError("Missing presentation slides.")
        prs = Presentation()
        blank = prs.slide_layouts[6] if len(prs.slide_layouts) > 6 else prs.slide_layouts[0]
        for item in slides:
            text = ""
            if isinstance(item, dict):
                text = str(item.get("text") or "")
            else:
                text = str(item or "")
            slide = prs.slides.add_slide(blank)
            box = slide.shapes.add_textbox(Inches(0.7), Inches(0.7), Inches(8.5), Inches(6.0))
            tf = box.text_frame
            tf.word_wrap = True
            lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
            if not lines:
                lines = [""]
            tf.text = lines[0]
            for line in lines[1:]:
                p = tf.add_paragraph()
                p.text = line
                p.font.size = Pt(18)
            if tf.paragraphs:
                tf.paragraphs[0].font.size = Pt(22)
        buf = io.BytesIO()
        prs.save(buf)
        return buf.getvalue(), (
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        )

    if kind == "pdf":
        pages = payload.get("pages")
        if not isinstance(pages, list) or not pages:
            raise EditorServiceError("Missing PDF page content.")
        pdf = pymupdf.open()
        try:
            for item in pages:
                text = ""
                if isinstance(item, dict):
                    text = str(item.get("text") or "")
                else:
                    text = str(item or "")
                page = pdf.new_page(width=595, height=842)  # A4
                rect = pymupdf.Rect(48, 48, 547, 794)
                page.insert_textbox(
                    rect,
                    text or " ",
                    fontsize=11,
                    fontname="helv",
                    align=pymupdf.TEXT_ALIGN_LEFT,
                )
            data = pdf.tobytes()
        finally:
            pdf.close()
        return data, "application/pdf"

    raise EditorServiceError(
        "Use an uploaded image file for image edits."
        if kind == "image"
        else "Unsupported editor payload."
    )


def parse_editor_json(raw: str) -> dict:
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise EditorServiceError("Invalid editor payload.") from exc
    if not isinstance(payload, dict):
        raise EditorServiceError("Invalid editor payload.")
    return payload
