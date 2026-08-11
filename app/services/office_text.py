from __future__ import annotations

from pathlib import Path

from openpyxl import load_workbook
from pptx import Presentation


MAX_SHEET_ROWS = 5000
MAX_SHEET_COLS = 150


def _cell_text(value) -> str:
    if value is None:
        return ""
    return str(value).strip()


def extract_xlsx_lines(path: Path) -> list[str]:
    """Extract visible cell text from an Excel workbook."""
    workbook = load_workbook(filename=str(path), data_only=True, read_only=True)
    lines: list[str] = []
    try:
        for sheet in workbook.worksheets:
            sheet_name = sheet.title.strip() or "Sheet"
            lines.append(f"[Sheet] {sheet_name}")
            row_count = 0
            for row in sheet.iter_rows(values_only=True, max_col=MAX_SHEET_COLS):
                values = [_cell_text(cell) for cell in row]
                # Trim trailing empties
                while values and not values[-1]:
                    values.pop()
                if not any(values):
                    continue
                lines.append(" | ".join(values))
                row_count += 1
                if row_count >= MAX_SHEET_ROWS:
                    lines.append("… (sheet truncated for indexing)")
                    break
    finally:
        workbook.close()
    return lines


def extract_xlsx_plain_text(path: Path) -> str:
    return "\n".join(extract_xlsx_lines(path)).strip()


def extract_pptx_lines(path: Path) -> list[str]:
    """Extract text from PowerPoint slides (shapes + tables)."""
    presentation = Presentation(str(path))
    lines: list[str] = []
    for index, slide in enumerate(presentation.slides, start=1):
        lines.append(f"[Slide {index}]")
        slide_texts: list[str] = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    text = "".join(run.text for run in paragraph.runs).strip()
                    if not text and paragraph.text:
                        text = paragraph.text.strip()
                    if text:
                        slide_texts.append(text)
            if getattr(shape, "has_table", False) and shape.has_table:
                for row in shape.table.rows:
                    cells = [cell.text.strip() for cell in row.cells if cell.text and cell.text.strip()]
                    if cells:
                        slide_texts.append(" | ".join(cells))
        if slide_texts:
            lines.extend(slide_texts)
        else:
            lines.append("(No text on this slide)")
    return lines


def extract_pptx_plain_text(path: Path) -> str:
    return "\n".join(extract_pptx_lines(path)).strip()
