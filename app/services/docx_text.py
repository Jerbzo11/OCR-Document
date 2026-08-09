from __future__ import annotations

from pathlib import Path

from docx import Document as DocxDocument
from docx.oxml.ns import qn


def _paragraph_text(paragraph_el) -> str:
    """Build visible text for one paragraph from its own runs only."""
    parts: list[str] = []
    # Avoid .iter() over the whole subtree — nested text-box paragraphs must
    # not be folded into an ancestor paragraph.
    for run in paragraph_el.xpath("./w:r | ./w:hyperlink//w:r | ./w:ins//w:r"):
        for child in run:
            if child.tag == qn("w:t") and child.text:
                parts.append(child.text)
            elif child.tag == qn("w:tab"):
                parts.append(" ")
            elif child.tag == qn("w:br"):
                parts.append("\n")
    return "".join(parts).strip()


def extract_docx_lines(path: Path) -> list[str]:
    """
    Extract readable text lines from a .docx file.

    Includes normal paragraphs, table cells, and text inside text boxes /
    shapes (common in payslips and designed Word layouts).
    """
    doc = DocxDocument(str(path))
    lines: list[str] = []
    seen: set[str] = set()

    for para in doc.element.body.iter(qn("w:p")):
        text = _paragraph_text(para)
        if not text:
            continue
        key = " ".join(text.split())
        if key in seen:
            continue
        seen.add(key)
        lines.append(text)

    if not lines:
        chunks = [t.text for t in doc.element.body.iter(qn("w:t")) if t.text and t.text.strip()]
        if chunks:
            lines.append(" ".join(chunks))

    return lines


def extract_docx_plain_text(path: Path) -> str:
    return "\n".join(extract_docx_lines(path)).strip()
