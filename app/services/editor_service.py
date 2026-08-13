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


def _safe_rgb_hex(color) -> str | None:
    raw = str(color or "").strip().lstrip("#").upper()
    if len(raw) == 8 and all(ch in "0123456789ABCDEF" for ch in raw):
        raw = raw[2:]
    if len(raw) == 6 and all(ch in "0123456789ABCDEF" for ch in raw):
        return raw
    return None


def _formula_parens_balanced(expr: str) -> bool:
    depth = 0
    in_str = False
    for ch in expr:
        if ch == '"':
            in_str = not in_str
            continue
        if in_str:
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0 and not in_str


def _auto_close_formula_parens(formula: str) -> str:
    body = formula[1:] if formula.startswith("=") else formula
    depth = 0
    in_str = False
    for ch in body:
        if ch == '"':
            in_str = not in_str
            continue
        if in_str:
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
    if depth <= 0:
        return formula
    return formula + (")" * depth)


def _normalize_xlsx_cell_text(value) -> str:
    if value is None:
        return ""
    text = str(value).replace("\r\n", "\n").replace("\r", "\n")
    # Strip illegal XML control chars (keep tab/newline).
    return "".join(ch for ch in text if ord(ch) >= 32 or ch in "\t\n")


def _set_cell_plain_string(target, text: str) -> None:
    """Force a literal string even if text looks like a formula (=...)."""
    from openpyxl.cell.cell import TYPE_STRING

    # openpyxl promotes values starting with "=" to formulas when using .value=
    # set_explicit_value keeps them as shared/inline strings for Excel.
    setter = getattr(target, "set_explicit_value", None)
    if callable(setter):
        setter(text, TYPE_STRING)
        return
    target._value = text
    target.data_type = TYPE_STRING


# Excel functions that are valid with zero arguments.
_ZERO_ARG_FUNCS = frozenset(
    {
        "NOW",
        "TODAY",
        "RAND",
        "PI",
        "TRUE",
        "FALSE",
        "NA",
        "SHEET",
        "SHEETS",
    }
)


def _is_excel_safe_formula(formula: str) -> bool:
    """
    Conservative check so desktop Excel won't repair-remove the formula record.
    Incomplete ops like '=A1+' or '==SUM(A1)' cause: Removed Records: Formula.
    """
    import re

    if not formula.startswith("="):
        return False
    body = formula[1:].strip()
    if not body or body.startswith("="):
        return False
    if not _formula_parens_balanced(formula):
        return False
    # Trailing incomplete tokens
    if re.search(r"[,+\-*/&^=<>]$", body):
        return False
    if body.endswith(("<=", ">=", "<>")):
        return False
    # Must start like a normal Excel expression
    if not re.match(r'^[A-Za-z_@(\-+0-9."]', body):
        return False
    # Disallow characters that commonly break OOXML formula parts
    if any(ord(ch) < 32 for ch in body):
        return False
    # HOUR()/SUM() empty calls (except true zero-arg funcs) often come from
    # unfinished Insert Function (=HOUR() and trip Excel repair on some builds.
    for match in re.finditer(r"\b([A-Za-z_][A-Za-z0-9.]*)\s*\(\s*\)", body):
        if match.group(1).upper() not in _ZERO_ARG_FUNCS:
            return False
    return True


def _sanitize_xlsx_package(data: bytes) -> bytes:
    """
    Post-process openpyxl output for desktop Excel compatibility.

    openpyxl 3.1 always writes empty <v></v> after formulas; Excel LTSC may treat
    that as unreadable content and remove formula records on open.
    """
    import re
    import zipfile
    from xml.sax.saxutils import escape

    empty_call_re = re.compile(
        r"(<c\b[^>]*>)\s*<f(?:\s[^>]*)?>([^<]*)</f>\s*(?:<v[^>]*>.*?</v>|<v\s*/>)?",
        re.IGNORECASE | re.DOTALL,
    )

    def _fix_sheet_xml(text: str) -> str:
        text = text.replace("<v></v>", "").replace("<v/>", "")

        def _cell_repl(match: re.Match) -> str:
            open_tag, formula = match.group(1), (match.group(2) or "").strip()
            formula_eq = formula if formula.startswith("=") else "=" + formula

            def _as_inline_text(shown: str) -> str:
                open_fixed = re.sub(r'\s+t="[^"]*"', "", open_tag)
                if open_fixed.endswith(">"):
                    open_fixed = open_fixed[:-1] + ' t="inlineStr">'
                return f"{open_fixed}<is><t>{escape(shown)}</t></is>"

            # Unfinished / empty-arg calls that Excel often strips on repair.
            bare = re.fullmatch(
                r"([A-Za-z_][A-Za-z0-9.]*)\(\)",
                formula,
            )
            if bare and bare.group(1).upper() not in _ZERO_ARG_FUNCS:
                return _as_inline_text(formula_eq)
            if not _formula_parens_balanced(formula_eq) or formula.endswith(
                (",", "+", "-", "*", "/", "^", "&", "=", "<", ">")
            ):
                return _as_inline_text(formula_eq)
            # Keep valid formula; empty <v> already stripped above.
            return f"{open_tag}<f>{formula}</f>"

        return empty_call_re.sub(_cell_repl, text)

    src = zipfile.ZipFile(io.BytesIO(data), "r")
    out_buf = io.BytesIO()
    try:
        with zipfile.ZipFile(out_buf, "w", compression=zipfile.ZIP_DEFLATED) as dst:
            for info in src.infolist():
                raw = src.read(info.filename)
                name = info.filename.replace("\\", "/")
                if name.startswith("xl/worksheets/") and name.endswith(".xml"):
                    text = raw.decode("utf-8", errors="replace")
                    raw = _fix_sheet_xml(text).encode("utf-8")
                elif name.endswith(".rels"):
                    text = raw.decode("utf-8", errors="replace")
                    # Prefer package-relative targets over absolute /xl/... paths.
                    text = re.sub(
                        r'Target="/xl/([^"]+)"',
                        r'Target="\1"',
                        text,
                    )
                    raw = text.encode("utf-8")
                new_info = zipfile.ZipInfo(filename=info.filename, date_time=info.date_time)
                new_info.compress_type = zipfile.ZIP_DEFLATED
                new_info.external_attr = info.external_attr
                dst.writestr(new_info, raw)
    finally:
        src.close()
    return out_buf.getvalue()


def _assign_xlsx_cell_value(target, value) -> None:
    """
    Write a cell value safely for desktop Excel.

    Incomplete/invalid formulas are stored as plain text so Excel does not show
    'Removed Records: Formula from /xl/worksheets/...' repair dialogs.
    """
    text = _normalize_xlsx_cell_text(value)
    if text.strip() == "":
        target.value = None
        return

    stripped = text.strip()
    # Leading apostrophe = force text (Excel / our editor convention)
    if stripped.startswith("'"):
        _set_cell_plain_string(target, stripped[1:])
        return

    if stripped.startswith("="):
        formula = " ".join(stripped.split())
        # Never auto-close on save — unfinished =HOUR( must stay text, not HOUR().
        if _is_excel_safe_formula(formula):
            target.value = formula
            return
        _set_cell_plain_string(target, stripped)
        return

    compact = stripped
    try:
        neg = compact.startswith("-")
        body = compact[1:] if neg else compact
        if body and body.replace(".", "", 1).isdigit():
            if body.count(".") > 1:
                target.value = text
            elif "." in body:
                target.value = float(compact)
            else:
                target.value = int(compact)
            return
    except Exception:
        pass
    target.value = text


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
                # ArrayFormula / special formula objects
                ref_text = getattr(value, "text", None) or getattr(value, "ref", None)
                if isinstance(ref_text, str) and ref_text.strip():
                    text = ref_text if ref_text.lstrip().startswith("=") else "=" + ref_text
                else:
                    text = str(value)
                text = "".join(ch for ch in text if ord(ch) >= 32 or ch in "\t\n")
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
                    target = ws.cell(row=r_idx, column=c_idx)
                    _assign_xlsx_cell_value(target, value)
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
                            font_kwargs["name"] = str(style["font"])[:64]
                        color = _safe_rgb_hex(style.get("color"))
                        if color:
                            font_kwargs["color"] = color
                        if font_kwargs:
                            target.font = Font(**font_kwargs)
                        fill = _safe_rgb_hex(style.get("fill"))
                        if fill:
                            target.fill = PatternFill(
                                fill_type="solid", fgColor=fill
                            )
                        align_kwargs = {}
                        align = str(style.get("align") or "").lower()
                        if align in {
                            "left",
                            "center",
                            "right",
                            "general",
                            "justify",
                            "fill",
                            "distributed",
                        }:
                            align_kwargs["horizontal"] = align
                        valign = str(style.get("valign") or "").lower()
                        if valign in {
                            "top",
                            "center",
                            "bottom",
                            "justify",
                            "distributed",
                        }:
                            align_kwargs["vertical"] = valign
                        if style.get("wrap"):
                            align_kwargs["wrap_text"] = True
                        if align_kwargs:
                            target.alignment = Alignment(**align_kwargs)
                        if style.get("numFmt"):
                            fmt = str(style["numFmt"])[:64]
                            if fmt and fmt.lower() != "general":
                                target.number_format = fmt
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
        data = _sanitize_xlsx_package(buf.getvalue())
        return data, (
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
