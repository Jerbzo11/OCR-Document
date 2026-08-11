from __future__ import annotations

import html
import re
from pathlib import Path

from openpyxl import load_workbook
from openpyxl.styles.colors import COLOR_INDEX
from openpyxl.utils import get_column_letter

# Approximate Office theme accents (when cells use theme colors)
_THEME_COLORS = {
    0: "FFFFFF",
    1: "000000",
    2: "E7E6E6",
    3: "44546A",
    4: "5B9BD5",
    5: "ED7D31",
    6: "A5A5A5",
    7: "FFC000",
    8: "4472C4",
    9: "70AD47",
}


def _rgb_hex(color) -> str | None:
    if color is None:
        return None
    try:
        rgb = getattr(color, "rgb", None)
        if rgb and isinstance(rgb, str) and rgb not in {"00000000", "Values must be of type"}:
            raw = rgb[-6:] if len(rgb) >= 6 else rgb
            if re.fullmatch(r"[0-9A-Fa-f]{6}", raw):
                return raw.upper()
        theme = getattr(color, "theme", None)
        if theme is not None and isinstance(theme, int):
            base = _THEME_COLORS.get(int(theme))
            if not base:
                return None
            tint = getattr(color, "tint", None) or 0
            return _apply_tint(base, float(tint))
        indexed = getattr(color, "indexed", None)
        if indexed is not None and isinstance(indexed, int):
            if 0 <= indexed < len(COLOR_INDEX):
                val = COLOR_INDEX[indexed]
                if isinstance(val, str) and len(val) >= 6:
                    return val[-6:].upper()
    except Exception:
        return None
    return None


def _apply_tint(hex6: str, tint: float) -> str:
    """Apply Excel-like tint (-1..1) to an RGB hex color."""
    try:
        r = int(hex6[0:2], 16)
        g = int(hex6[2:4], 16)
        b = int(hex6[4:6], 16)
    except Exception:
        return hex6
    if tint < 0:
        f = 1.0 + tint
        r, g, b = int(r * f), int(g * f), int(b * f)
    elif tint > 0:
        r = int(r + (255 - r) * tint)
        g = int(g + (255 - g) * tint)
        b = int(b + (255 - b) * tint)
    return f"{max(0, min(255, r)):02X}{max(0, min(255, g)):02X}{max(0, min(255, b)):02X}"


def _border_css(side) -> str | None:
    if side is None or not getattr(side, "style", None):
        return None
    style = str(side.style or "").lower()
    width = {
        "hair": "1px",
        "thin": "1px",
        "medium": "2px",
        "thick": "3px",
        "double": "3px",
        "dotted": "1px",
        "dashed": "1px",
        "mediumDashed": "2px",
        "dashDot": "1px",
        "mediumDashDot": "2px",
        "dashDotDot": "1px",
        "mediumDashDotDot": "2px",
        "slantDashDot": "1px",
    }.get(style, "1px")
    line = "double" if style == "double" else ("dashed" if "dash" in style else ("dotted" if style == "dotted" else "solid"))
    color = _rgb_hex(getattr(side, "color", None)) or "B0B0B0"
    return f"{width} {line} #{color}"


def _format_display(value, number_format: str | None) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)) and number_format:
        fmt = number_format
        try:
            if "%" in fmt:
                decimals = 2 if "0.00%" in fmt or "0.0%" in fmt else 0
                return f"{float(value) * 100:.{decimals}f}%"
            if "0.00" in fmt or "#,##0.00" in fmt:
                text = f"{float(value):,.2f}" if "#,##0" in fmt else f"{float(value):.2f}"
                if "$" in fmt or "₱" in fmt:
                    return "$" + text
                return text
            if "#,##0" in fmt:
                return f"{float(value):,.0f}"
            if fmt in {"0", "0.0", "0.00"}:
                decimals = 0 if fmt == "0" else (1 if fmt == "0.0" else 2)
                return f"{float(value):.{decimals}f}"
        except Exception:
            pass
    if hasattr(value, "strftime"):
        try:
            return value.strftime("%Y-%m-%d")
        except Exception:
            pass
    return str(value)


def _col_width_px(ws, col_idx: int) -> int:
    letter = get_column_letter(col_idx)
    dim = ws.column_dimensions.get(letter)
    width = getattr(dim, "width", None) if dim else None
    if not width:
        width = getattr(ws.sheet_format, "defaultColWidth", None) or 10
    # Excel width ≈ characters; rough px conversion
    return max(36, int(float(width) * 9))


def _row_height_px(ws, row_idx: int) -> int | None:
    dim = ws.row_dimensions.get(row_idx)
    height = getattr(dim, "height", None) if dim else None
    if not height:
        return None
    return max(18, int(float(height) * 1.33))


def _col_letters_to_index(letters: str) -> int:
    n = 0
    for ch in letters.upper():
        if "A" <= ch <= "Z":
            n = n * 26 + (ord(ch) - 64)
    return max(1, n)


def _extents_from_xlsx_xml(path: Path) -> dict[str, tuple[int, int]]:
    """
    Scan worksheet XML inside the .xlsx zip for true max row/col.
    openpyxl ws.max_row can under-report on some files; this is the source of truth.
    """
    import re
    from zipfile import ZipFile
    from xml.etree import ElementTree as ET

    NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    out: dict[str, tuple[int, int]] = {}

    try:
        with ZipFile(path, "r") as zf:
            names = set(zf.namelist())
            wb_xml = ET.fromstring(zf.read("xl/workbook.xml"))
            rels_xml = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
            rid_target: dict[str, str] = {}
            for rel in rels_xml:
                if not str(rel.tag).endswith("Relationship"):
                    continue
                rid = rel.attrib.get("Id") or ""
                target = rel.attrib.get("Target") or ""
                if not rid or not target:
                    continue
                if target.startswith("/"):
                    target = target.lstrip("/")
                elif not target.startswith("xl/"):
                    target = "xl/" + target.lstrip("./")
                rid_target[rid] = target

            for sh in wb_xml.findall("m:sheets/m:sheet", NS):
                name = sh.attrib.get("name") or "Sheet"
                rid = sh.attrib.get(f"{REL_NS}id") or sh.attrib.get("id")
                target = rid_target.get(rid or "", "")
                if not target or target not in names:
                    # common fallback
                    alt = target.replace("xl/", "") if target else ""
                    if alt and alt in names:
                        target = alt
                    else:
                        continue
                raw = zf.read(target)
                max_r = 1
                max_c = 1
                # dimension="A1:G245"
                dim = re.search(br'dimension[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"', raw)
                if dim:
                    max_c = max(max_c, _col_letters_to_index(dim.group(3).decode("ascii")))
                    max_r = max(max_r, int(dim.group(4)))
                # every row index
                for m in re.finditer(br'<row[^>]*\br="(\d+)"', raw):
                    max_r = max(max_r, int(m.group(1)))
                # every cell ref
                for m in re.finditer(br'<c[^>]*\br="([A-Z]+)(\d+)"', raw):
                    max_c = max(max_c, _col_letters_to_index(m.group(1).decode("ascii")))
                    max_r = max(max_r, int(m.group(2)))
                out[name] = (max_r, max_c)
    except Exception:
        return {}
    return out


def _used_bounds(ws, xml_extent: tuple[int, int] | None = None) -> tuple[int, int]:
    """Return (max_row, max_col) covering actual content + merges + XML extent."""
    max_row = max(1, int(ws.max_row or 1))
    max_col = max(1, int(ws.max_column or 1))

    try:
        dim = ws.dimensions  # e.g. "A1:G120"
        if dim and ":" in dim:
            from openpyxl.utils import range_boundaries

            _min_c, _min_r, max_c_d, max_r_d = range_boundaries(dim)
            max_row = max(max_row, int(max_r_d or 1))
            max_col = max(max_col, int(max_c_d or 1))
    except Exception:
        pass

    for merged in ws.merged_cells.ranges:
        max_row = max(max_row, int(merged.max_row or 1))
        max_col = max(max_col, int(merged.max_col or 1))

    if xml_extent:
        max_row = max(max_row, int(xml_extent[0] or 1))
        max_col = max(max_col, int(xml_extent[1] or 1))

    # Never shrink below XML/openpyxl extent — only trim absurd ghost ranges.
    if max_row > 8000:
        max_row = 8000
    if max_col > 200:
        max_col = 200

    return max(1, max_row), max(1, max_col)


def build_xlsx_grid_html(path: Path) -> str:
    """Build a read-only Excel-like HTML grid that mirrors file formatting."""
    if not path.exists():
        return "<p class='muted'>File missing.</p>"

    # Soft safety caps for extreme sheets
    MAX_PREVIEW_ROWS = 10000
    MAX_PREVIEW_COLS = 200

    xml_extents = _extents_from_xlsx_xml(path)

    # data_only for cached calculated values (when saved by Excel)
    wb_values = load_workbook(path, data_only=True, read_only=False)
    wb_styles = load_workbook(path, data_only=False, read_only=False)
    try:
        sheet_names = list(wb_styles.sheetnames)
        if not sheet_names:
            return "<p class='muted'>(Empty workbook.)</p>"

        parts: list[str] = [
            "<style>",
            ".xlsx-view{font:13px/1.35 'Segoe UI',Calibri,DM Sans,sans-serif;color:#111;}",
            ".xlsx-view-note{margin:0 0 .55rem;font-size:12px;color:#166534;}",
            ".xlsx-tabs{display:flex;flex-wrap:wrap;gap:.25rem;margin:0 0 .55rem;position:sticky;top:0;z-index:3;background:#fff;padding:.25rem 0;}",
            ".xlsx-tab{border:1px solid #c7e6d1;background:#f0fdf4;color:#166534;"
            "border-radius:6px 6px 0 0;padding:.28rem .7rem;font:600 12px/1 'Segoe UI',sans-serif;cursor:pointer;}",
            ".xlsx-tab.is-active{background:#15803d;color:#fff;border-color:#15803d;}",
            ".xlsx-sheet{display:none;overflow:visible;border:1px solid #cbd5e1;border-radius:0 8px 8px 8px;"
            "background:#fff;}",
            ".xlsx-sheet.is-active{display:block;}",
            ".xlsx-sheet-scroll{overflow:auto;max-width:100%;max-height:none;}",
            ".xlsx-table{border-collapse:collapse;table-layout:fixed;min-width:100%;}",
            ".xlsx-table th.xlsx-corner,.xlsx-table th.xlsx-colh,.xlsx-table th.xlsx-rowh{"
            "background:#f3f4f6;color:#374151;font-weight:600;border:1px solid #d1d5db;"
            "text-align:center;padding:2px 4px;position:sticky;z-index:1;}",
            ".xlsx-table th.xlsx-colh{top:0;}",
            ".xlsx-table th.xlsx-rowh{left:0;}",
            ".xlsx-table th.xlsx-corner{left:0;top:0;z-index:2;}",
            ".xlsx-table td{border:1px solid #e5e7eb;padding:2px 6px;vertical-align:middle;"
            "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:#fff;}",
            ".xlsx-table td.xlsx-wrap{white-space:pre-wrap;overflow:visible;}",
            ".xlsx-empty{padding:1rem;color:#64748b;}",
            ".xlsx-trunc-note{margin:.55rem 0 0;font-size:12px;color:#b45309;}",
            "</style>",
            "<div class='xlsx-view'>",
            "<p class='xlsx-view-note'>Spreadsheet preview — scroll down/right to see the full sheet</p>",
            "<div class='xlsx-tabs' role='tablist'>",
        ]

        for idx, name in enumerate(sheet_names):
            active = " is-active" if idx == 0 else ""
            safe = html.escape(name)
            parts.append(
                f"<button type='button' class='xlsx-tab{active}' data-xlsx-tab='{idx}'>{safe}</button>"
            )
        parts.append("</div>")

        for idx, name in enumerate(sheet_names):
            ws = wb_styles[name]
            ws_val = wb_values[name] if name in wb_values.sheetnames else None
            active = " is-active" if idx == 0 else ""
            parts.append(f"<div class='xlsx-sheet{active}' data-xlsx-sheet='{idx}'>")

            used_row, used_col = _used_bounds(ws, xml_extents.get(name))
            truncated = used_row > MAX_PREVIEW_ROWS or used_col > MAX_PREVIEW_COLS
            max_row = min(used_row, MAX_PREVIEW_ROWS)
            max_col = min(used_col, MAX_PREVIEW_COLS)
            parts.append(
                f"<p class='xlsx-view-note'>Sheet <strong>{html.escape(name)}</strong> · "
                f"showing <strong>{max_row}</strong> rows × <strong>{max_col}</strong> columns</p>"
            )

            # Merged cell map: top-left owns span; covered cells skip
            merge_origin: dict[tuple[int, int], tuple[int, int]] = {}
            covered: set[tuple[int, int]] = set()
            for merged in ws.merged_cells.ranges:
                min_r, min_c, max_r, max_c = merged.min_row, merged.min_col, merged.max_row, merged.max_col
                if min_r > max_row or min_c > max_col:
                    continue
                max_r = min(max_r, max_row)
                max_c = min(max_c, max_col)
                merge_origin[(min_r, min_c)] = (max_r - min_r + 1, max_c - min_c + 1)
                for r in range(min_r, max_r + 1):
                    for c in range(min_c, max_c + 1):
                        if (r, c) != (min_r, min_c):
                            covered.add((r, c))

            col_widths = [_col_width_px(ws, c) for c in range(1, max_col + 1)]
            parts.append("<div class='xlsx-sheet-scroll'>")
            parts.append("<table class='xlsx-table'><colgroup>")
            parts.append("<col style='width:42px'>")
            for w in col_widths:
                parts.append(f"<col style='width:{w}px'>")
            parts.append("</colgroup><thead><tr>")
            parts.append("<th class='xlsx-corner'></th>")
            for c in range(1, max_col + 1):
                parts.append(f"<th class='xlsx-colh'>{html.escape(get_column_letter(c))}</th>")
            parts.append("</tr></thead><tbody>")

            for r in range(1, max_row + 1):
                rh = _row_height_px(ws, r)
                tr_style = f" style='height:{rh}px'" if rh else ""
                parts.append(f"<tr{tr_style}>")
                parts.append(f"<th class='xlsx-rowh'>{r}</th>")
                for c in range(1, max_col + 1):
                    if (r, c) in covered:
                        continue
                    cell = ws.cell(r, c)
                    span = merge_origin.get((r, c))
                    rowspan = span[0] if span else 1
                    colspan = span[1] if span else 1

                    value = None
                    if ws_val is not None:
                        try:
                            value = ws_val.cell(r, c).value
                        except Exception:
                            value = None
                    if value is None:
                        value = cell.value

                    display = _format_display(value, cell.number_format)
                    styles: list[str] = []
                    classes: list[str] = []

                    font = cell.font
                    if font is not None:
                        if font.bold:
                            styles.append("font-weight:700")
                        if font.italic:
                            styles.append("font-style:italic")
                        if font.underline and font.underline != "none":
                            styles.append("text-decoration:underline")
                        if font.size:
                            try:
                                styles.append(f"font-size:{float(font.size)}pt")
                            except (TypeError, ValueError):
                                pass
                        if font.name:
                            styles.append(f"font-family:{html.escape(str(font.name))},Calibri,sans-serif")
                        fc = _rgb_hex(getattr(font, "color", None))
                        if fc:
                            styles.append(f"color:#{fc}")

                    fill = cell.fill
                    if fill is not None and getattr(fill, "fill_type", None) in {"solid", "patternFill"}:
                        fg = _rgb_hex(getattr(fill, "fgColor", None)) or _rgb_hex(getattr(fill, "start_color", None))
                        if fg and fg.upper() not in {"000000"}:
                            styles.append(f"background:#{fg}")

                    align = cell.alignment
                    if align is not None:
                        if align.horizontal:
                            h = str(align.horizontal)
                            if h in {"left", "center", "right", "justify"}:
                                styles.append(f"text-align:{h}")
                            elif h == "general":
                                if isinstance(value, (int, float)) and not isinstance(value, bool):
                                    styles.append("text-align:right")
                        if align.vertical:
                            v = str(align.vertical)
                            if v in {"top", "center", "bottom"}:
                                styles.append(f"vertical-align:{'middle' if v == 'center' else v}")
                        if align.wrap_text:
                            classes.append("xlsx-wrap")
                            styles.append("white-space:pre-wrap")

                    border = cell.border
                    if border is not None:
                        for edge, attr in (
                            ("top", border.top),
                            ("right", border.right),
                            ("bottom", border.bottom),
                            ("left", border.left),
                        ):
                            css = _border_css(attr)
                            if css:
                                styles.append(f"border-{edge}:{css}")

                    attrs = ""
                    if rowspan > 1:
                        attrs += f" rowspan='{rowspan}'"
                    if colspan > 1:
                        attrs += f" colspan='{colspan}'"
                    class_attr = f" class='{' '.join(classes)}'" if classes else ""
                    style_attr = f" style='{'; '.join(styles)}'" if styles else ""
                    title = html.escape(str(cell.value)) if cell.value is not None else ""
                    title_attr = f" title='{title}'" if title and str(cell.value).startswith("=") else ""
                    parts.append(
                        f"<td{attrs}{class_attr}{style_attr}{title_attr}>{html.escape(display)}</td>"
                    )
                parts.append("</tr>")

            parts.append("</tbody></table></div>")
            if truncated:
                parts.append(
                    "<p class='xlsx-trunc-note'>"
                    f"Showing first {max_row} rows × {max_col} columns "
                    f"(sheet used range ~{used_row}×{used_col}). "
                    "Download the file to see everything beyond this preview cap."
                    "</p>"
                )
            parts.append("</div>")

        parts.append(
            "<script>"
            "(function(){"
            "var root=document.currentScript&&document.currentScript.parentElement;"
            "if(!root) return;"
            "root.querySelectorAll('[data-xlsx-tab]').forEach(function(btn){"
            "btn.addEventListener('click',function(){"
            "var i=btn.getAttribute('data-xlsx-tab');"
            "root.querySelectorAll('[data-xlsx-tab]').forEach(function(b){b.classList.toggle('is-active',b===btn);});"
            "root.querySelectorAll('[data-xlsx-sheet]').forEach(function(s){"
            "s.classList.toggle('is-active',s.getAttribute('data-xlsx-sheet')===i);"
            "});"
            "});"
            "});"
            "})();"
            "</script>"
            "</div>"
        )
        return "\n".join(parts)
    finally:
        wb_values.close()
        wb_styles.close()
