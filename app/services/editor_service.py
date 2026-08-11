from __future__ import annotations

import io
import json
from pathlib import Path

import pymupdf
from openpyxl import Workbook, load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter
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


def _excel_col_width_to_px(width) -> int | None:
    if width is None:
        return None
    try:
        w = float(width)
    except (TypeError, ValueError):
        return None
    if w <= 0:
        return None
    # Excel character width → approximate CSS pixels
    return max(36, int(round(w * 7 + 5)))


def _px_to_excel_col_width(px) -> float | None:
    try:
        value = float(px)
    except (TypeError, ValueError):
        return None
    if value <= 0:
        return None
    return max(3.0, round((value - 5) / 7, 2))


def _excel_row_height_to_px(height) -> int | None:
    if height is None:
        return None
    try:
        h = float(height)
    except (TypeError, ValueError):
        return None
    if h <= 0:
        return None
    # Points → CSS pixels (96dpi)
    return max(14, int(round(h * 96 / 72)))


def _px_to_excel_row_height(px) -> float | None:
    try:
        value = float(px)
    except (TypeError, ValueError):
        return None
    if value <= 0:
        return None
    return max(10.0, round(value * 72 / 96, 2))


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
        from openpyxl.styles.colors import COLOR_INDEX

        def _rgb_hex(color) -> str | None:
            if color is None:
                return None
            try:
                rgb = getattr(color, "rgb", None)
                if rgb and isinstance(rgb, str):
                    raw = rgb[-6:] if len(rgb) >= 6 else rgb
                    if len(raw) == 6:
                        return raw.upper()
                theme = getattr(color, "theme", None)
                if theme is not None:
                    return None
                indexed = getattr(color, "indexed", None)
                if indexed is not None and isinstance(indexed, int):
                    if 0 <= indexed < len(COLOR_INDEX):
                        val = COLOR_INDEX[indexed]
                        if isinstance(val, str) and len(val) >= 6:
                            return val[-6:].upper()
            except Exception:
                return None
            return None

        def _cell_payload(cell) -> str | dict:
            value = cell.value
            if value is None:
                text = ""
            else:
                text = str(value)
            style: dict = {}
            font = cell.font
            if font is not None:
                if font.bold:
                    style["bold"] = True
                if font.italic:
                    style["italic"] = True
                if font.underline and font.underline != "none":
                    style["underline"] = True
                if font.size:
                    try:
                        style["size"] = float(font.size)
                    except (TypeError, ValueError):
                        pass
                if font.name:
                    style["font"] = str(font.name)
                color = _rgb_hex(getattr(font, "color", None))
                if color and color not in {"000000", "FFFFFF"}:
                    style["color"] = color
            fill = cell.fill
            if fill is not None and getattr(fill, "fill_type", None) == "solid":
                fg = _rgb_hex(getattr(fill, "fgColor", None))
                if fg and fg.upper() not in {"000000", "FFFFFF"}:
                    style["fill"] = fg
            align = cell.alignment
            if align is not None:
                if align.horizontal:
                    style["align"] = str(align.horizontal)
                if align.vertical:
                    style["valign"] = str(align.vertical)
                if align.wrap_text:
                    style["wrap"] = True
            if cell.number_format and cell.number_format not in {"General", "general"}:
                style["numFmt"] = str(cell.number_format)
            if style:
                return {"v": text, "s": style}
            return text

        sheets: dict[str, list] = {}
        sheet_meta: dict[str, dict] = {}
        wb = load_workbook(path, data_only=False, read_only=False)
        try:
            for name in wb.sheetnames:
                ws = wb[name]
                rows: list = []
                if ws.max_row and ws.max_column:
                    for row in ws.iter_rows(
                        min_row=1,
                        max_row=max(1, ws.max_row),
                        min_col=1,
                        max_col=max(1, ws.max_column),
                    ):
                        rows.append([_cell_payload(cell) for cell in row])
                if not rows:
                    rows = [[""]]
                sheets[name] = rows
                col_widths: dict[str, int] = {}
                for letter, dim in ws.column_dimensions.items():
                    px = _excel_col_width_to_px(getattr(dim, "width", None))
                    if px is None:
                        continue
                    try:
                        idx = column_index_from_string(str(letter)) - 1
                    except (TypeError, ValueError):
                        continue
                    if idx >= 0:
                        col_widths[str(idx)] = px
                row_heights: dict[str, int] = {}
                for row_idx, dim in ws.row_dimensions.items():
                    px = _excel_row_height_to_px(getattr(dim, "height", None))
                    if px is None:
                        continue
                    try:
                        r0 = int(row_idx) - 1
                    except (TypeError, ValueError):
                        continue
                    if r0 >= 0:
                        row_heights[str(r0)] = px
                sheet_meta[name] = {
                    "colWidths": col_widths,
                    "rowHeights": row_heights,
                }
            named_ranges: dict[str, str] = {}
            try:
                defined = getattr(wb, "defined_names", None)
                values = []
                if defined is not None:
                    if hasattr(defined, "definedName"):
                        values = list(defined.definedName)
                    elif hasattr(defined, "values"):
                        values = list(defined.values())
                    else:
                        try:
                            values = list(defined)
                        except Exception:
                            values = []
                for dn in values:
                    try:
                        title = str(getattr(dn, "name", "") or "").strip()
                        attr = str(getattr(dn, "attr_text", "") or "").strip()
                        if not title or not attr:
                            continue
                        simple = attr.split("!")[-1].replace("$", "")
                        if simple:
                            named_ranges[title] = simple
                    except Exception:
                        continue
            except Exception:
                named_ranges = {}
        finally:
            wb.close()
        base["sheets"] = sheets
        base["sheet_meta"] = sheet_meta
        base["named_ranges"] = named_ranges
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
        from openpyxl.styles import Alignment, Font, PatternFill

        sheets = payload.get("sheets")
        if not isinstance(sheets, dict) or not sheets:
            raise EditorServiceError("Missing spreadsheet data.")
        sheet_meta = payload.get("sheet_meta")
        if not isinstance(sheet_meta, dict):
            sheet_meta = {}
        wb = Workbook()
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
                    value = cell
                    style = {}
                    if isinstance(cell, dict):
                        value = cell.get("v", "")
                        style = cell.get("s") if isinstance(cell.get("s"), dict) else {}
                    text = "" if value is None else str(value)
                    target = ws.cell(row=r_idx, column=c_idx)
                    if text.startswith("="):
                        target.value = text
                    else:
                        # Keep numeric-looking plain values as numbers when possible.
                        try:
                            if text.strip() != "" and text.strip().replace(".", "", 1).isdigit():
                                target.value = float(text) if "." in text else int(text)
                            else:
                                target.value = text
                        except Exception:
                            target.value = text
                    if style:
                        font_kwargs = {}
                        if style.get("bold"):
                            font_kwargs["bold"] = True
                        if style.get("italic"):
                            font_kwargs["italic"] = True
                        if style.get("underline"):
                            font_kwargs["underline"] = "single"
                        if style.get("size"):
                            try:
                                font_kwargs["size"] = float(style["size"])
                            except (TypeError, ValueError):
                                pass
                        if style.get("font"):
                            font_kwargs["name"] = str(style["font"])
                        if style.get("color"):
                            font_kwargs["color"] = str(style["color"]).lstrip("#")
                        if font_kwargs:
                            target.font = Font(**font_kwargs)
                        if style.get("fill"):
                            fill = str(style["fill"]).lstrip("#")
                            target.fill = PatternFill(
                                fill_type="solid", fgColor=fill
                            )
                        align_kwargs = {}
                        if style.get("align"):
                            align_kwargs["horizontal"] = str(style["align"])
                        if style.get("valign"):
                            align_kwargs["vertical"] = str(style["valign"])
                        if style.get("wrap"):
                            align_kwargs["wrap_text"] = True
                        if align_kwargs:
                            target.alignment = Alignment(**align_kwargs)
                        if style.get("numFmt"):
                            target.number_format = str(style["numFmt"])
            meta = sheet_meta.get(name) if isinstance(sheet_meta.get(name), dict) else {}
            col_widths = meta.get("colWidths") if isinstance(meta.get("colWidths"), dict) else {}
            row_heights = meta.get("rowHeights") if isinstance(meta.get("rowHeights"), dict) else {}
            for key, px in col_widths.items():
                try:
                    c_idx = int(key) + 1
                except (TypeError, ValueError):
                    continue
                if c_idx < 1:
                    continue
                excel_w = _px_to_excel_col_width(px)
                if excel_w is not None:
                    ws.column_dimensions[get_column_letter(c_idx)].width = excel_w
            for key, px in row_heights.items():
                try:
                    r_idx = int(key) + 1
                except (TypeError, ValueError):
                    continue
                if r_idx < 1:
                    continue
                excel_h = _px_to_excel_row_height(px)
                if excel_h is not None:
                    ws.row_dimensions[r_idx].height = excel_h
        named_ranges = payload.get("named_ranges")
        if isinstance(named_ranges, dict):
            import re

            from openpyxl.workbook.defined_name import DefinedName

            first_sheet = wb.sheetnames[0] if wb.sheetnames else "Sheet"
            for name, ref in named_ranges.items():
                title = str(name or "").strip()
                attr = str(ref or "").strip().replace("$", "")
                if not title or not attr:
                    continue
                if not re.match(r"^[A-Za-z_][A-Za-z0-9_.]*$", title):
                    continue
                try:
                    dn = DefinedName(name=title, attr_text=f"'{first_sheet}'!{attr}")
                    wb.defined_names.add(dn)
                except Exception:
                    continue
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
