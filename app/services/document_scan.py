from __future__ import annotations

import re
import tempfile
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Any

import pymupdf

from app.models.document import Document
from app.services import document_service, ocr_service, preview_service
from app.services.docx_text import extract_docx_plain_text
from app.services.office_text import extract_pptx_plain_text, extract_xlsx_plain_text


def _rx(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern, re.IGNORECASE)


# Document field / authenticity cues (case-insensitive).
DOCUMENT_FIELD_RULES: list[tuple[str, re.Pattern[str], str]] = [
    ("e_signature", _rx(r"\be[-\s]?signature\b"), "medium"),
    ("digital_signature", _rx(r"\bdigital\s+signature\b"), "medium"),
    ("electronic_signature", _rx(r"\belectronic\s+signature\b"), "medium"),
    ("signature_label", _rx(r"\bsign\s+here\b"), "medium"),
    ("signature_label", _rx(r"\bsig\b"), "medium"),
    ("signature_label", _rx(r"\bsignature\b"), "medium"),
    ("parental_signature", _rx(r"\bparent'?s?\s+signature\b"), "medium"),
    ("parental_signature", _rx(r"\bparental\s+signature\b"), "medium"),
    ("guardian_signature", _rx(r"\bguardian\s+signature\b"), "medium"),
    (
        "guardian_signature",
        _rx(r"\bparents?\s*/\s*guardians?\s+signature\b"),
        "medium",
    ),
    (
        "guardian_signature",
        _rx(r"\bsignature\s+of\s+parent\s*/\s*guardian\b"),
        "medium",
    ),
    ("authorized_signature", _rx(r"\bauthorized\s+signature\b"), "medium"),
    ("authorized_signature", _rx(r"\bauthorized\s+signatory\b"), "medium"),
    ("witness_signature", _rx(r"\bwitness\s+signature\b"), "medium"),
    ("witness_signature", _rx(r"\bwitness\b"), "low"),
    ("applicant_signature", _rx(r"\bapplicant\s+signature\b"), "medium"),
    ("employee_signature", _rx(r"\bemployee\s+signature\b"), "medium"),
    ("student_signature", _rx(r"\bstudent\s+signature\b"), "medium"),
    ("notary_signature", _rx(r"\bnotary\s+signature\b"), "medium"),
    ("notary_signature", _rx(r"\bnotary\s+public\b"), "medium"),
    ("notary_signature", _rx(r"\bnotarized\b"), "medium"),
    ("seal", _rx(r"\bseal\b"), "medium"),
    ("official_seal", _rx(r"\bofficial\s+seal\b"), "medium"),
    ("dry_seal", _rx(r"\bdry\s+seal\b"), "medium"),
    ("company_seal", _rx(r"\bcompany\s+seal\b"), "medium"),
    ("stamp", _rx(r"\bstamp\b"), "low"),
    ("approved", _rx(r"\bapproved\s+by\b"), "medium"),
    ("approved", _rx(r"\bapproved\b"), "low"),
    ("verified", _rx(r"\bverified\s+by\b"), "medium"),
    ("verified", _rx(r"\bverified\b"), "low"),
    ("validated", _rx(r"\bvalidated\s+by\b"), "medium"),
    ("certified", _rx(r"\bcertified\s+true\s+copy\b"), "medium"),
    ("certified", _rx(r"\bcertified\s+by\b"), "medium"),
    ("noted_by", _rx(r"\bnoted\s+by\b"), "medium"),
    ("reviewed_by", _rx(r"\breviewed\s+by\b"), "medium"),
    ("endorsed", _rx(r"\bendorsed\s+by\b"), "medium"),
    ("endorsed", _rx(r"\bendorse\b"), "low"),
    ("qr_code", _rx(r"\bqr\s*code\b"), "low"),
    ("barcode", _rx(r"\bbar\s*code\b"), "low"),
    ("date_approved", _rx(r"\bdate\s+approved\b"), "medium"),
    ("date_signed", _rx(r"\bdate\s+signed\b"), "medium"),
    ("effective_date", _rx(r"\beffective\s+date\b"), "medium"),
    ("signed_by", _rx(r"\bsigned\s+by\b"), "medium"),
]

# Suspicious / potentially malicious markers (case-insensitive).
MALICIOUS_RULES: list[tuple[str, re.Pattern[str], str]] = [
    ("malicious_url", _rx(r"https?:"), "high"),
    ("malicious_url", _rx(r"\bftp:"), "high"),
    ("malicious_url", _rx(r"\bfile:"), "high"),
    # Dangerous file extensions / payloads
    ("malicious_payload", _rx(r"\.exe\b"), "high"),
    ("malicious_payload", _rx(r"\.bat\b"), "high"),
    ("malicious_payload", _rx(r"\.cmd\b"), "high"),
    ("malicious_payload", _rx(r"\.ps1\b"), "high"),
    ("malicious_payload", _rx(r"\.vbs\b"), "high"),
    ("malicious_payload", _rx(r"\.scr\b"), "high"),
    ("malicious_payload", _rx(r"\.msi\b"), "high"),
    ("malicious_payload", _rx(r"\.dll\b"), "high"),
    ("malicious_payload", _rx(r"\.jar\b"), "high"),
    # Download / remote execution tooling
    ("malicious_tool", _rx(r"\bwget\b"), "high"),
    ("malicious_tool", _rx(r"\bcurl\b"), "high"),
    ("malicious_tool", _rx(r"\bpowershell\b"), "high"),
    ("malicious_tool", _rx(r"\binvoke-webrequest\b"), "high"),
    ("malicious_tool", _rx(r"\binvoke-expression\b"), "high"),
    ("malicious_tool", _rx(r"\bcertutil\b"), "high"),
    ("malicious_tool", _rx(r"\bbitsadmin\b"), "high"),
    ("malicious_tool", _rx(r"\bcmd\.exe\b"), "high"),
    ("malicious_tool", _rx(r"\bbash\b"), "medium"),
    ("malicious_tool", _rx(r"/bin/sh\b"), "high"),
    # Script / XSS style markers
    ("malicious_script", _rx(r"\bjavascript\b"), "high"),
    ("malicious_script", _rx(r"<\s*script\b"), "high"),
    ("malicious_script", _rx(r"<\s*/\s*script\s*>"), "high"),
    ("malicious_script", _rx(r"<\s*iframe\b"), "high"),
    ("malicious_script", _rx(r"<\s*img\b"), "high"),
    ("malicious_script", _rx(r"\bonerror\s*="), "high"),
    ("malicious_script", _rx(r"\beval\s*\("), "high"),
    ("malicious_script", _rx(r"\bdocument\.cookie\b"), "high"),
    ("malicious_script", _rx(r"\bbase64\b"), "medium"),
    # SQL injection fragments
    ("malicious_sql", _rx(r"\bSELECT\b"), "high"),
    ("malicious_sql", _rx(r"\bINSERT\b"), "high"),
    ("malicious_sql", _rx(r"\bDROP\b"), "high"),
    ("malicious_sql", _rx(r"\bUNION\b"), "high"),
    # Embedded form / phishing-ish HTML attributes
    ("suspicious_form", _rx(r"\brequired\b"), "medium"),
    ("suspicious_form", _rx(r"\boptional\b"), "medium"),
    ("suspicious_form", _rx(r"\breadonly\b"), "medium"),
    ("suspicious_form", _rx(r"\bdisabled\b"), "medium"),
    ("suspicious_form", _rx(r"\bplaceholder\b"), "medium"),
    ("suspicious_form", _rx(r"\bmaxlength\b"), "medium"),
    ("suspicious_form", _rx(r"\bminlength\b"), "medium"),
    # Office macro / social-engineering cues
    ("suspicious_macro", _rx(r"\benable\s+content\b"), "high"),
    ("suspicious_macro", _rx(r"\benable\s+macros?\b"), "high"),
    ("suspicious_macro", _rx(r"\bautoopen\b"), "high"),
    ("suspicious_macro", _rx(r"\bmacro[s]?\b"), "medium"),
]

# Labels that commonly need a handwritten/digital signature nearby.
SIGNATURE_GAP_LABELS = [
    _rx(r"\bsignature\b"),
    _rx(r"\bsign\s+here\b"),
    _rx(r"\be[-\s]?signature\b"),
    _rx(r"\bdigital\s+signature\b"),
    _rx(r"\belectronic\s+signature\b"),
    _rx(r"\bauthorized\s+signature\b"),
    _rx(r"\bauthorized\s+signatory\b"),
    _rx(r"\bparent'?s?\s+signature\b"),
    _rx(r"\bparental\s+signature\b"),
    _rx(r"\bguardian\s+signature\b"),
    _rx(r"\bwitness\s+signature\b"),
    _rx(r"\bapplicant\s+signature\b"),
    _rx(r"\bemployee\s+signature\b"),
    _rx(r"\bstudent\s+signature\b"),
    _rx(r"\bnotary\s+signature\b"),
    _rx(r"\bsig\b"),
]

EXPIRY_CONTEXT = _rx(
    r"(expir\w*|valid\s+until|valid\s+thru|validity|due\s+date|effective\s+until|effective\s+date|date\s+approved|date\s+signed)"
)

DATE_PATTERNS = [
    re.compile(r"\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b"),
    re.compile(r"\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b"),
    re.compile(
        r"\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)\s+(\d{1,2}),?\s+(\d{4})\b",
        re.I,
    ),
]


@dataclass
class Finding:
    type: str
    message: str
    severity: str
    page: int = 1
    bbox: list[float] | None = None
    text: str | None = None


def _parse_date_from_text(text: str) -> date | None:
    text = text.strip()
    m = DATE_PATTERNS[0].search(text)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        try:
            return date(y, mo, d)
        except ValueError:
            return None

    m = DATE_PATTERNS[1].search(text)
    if m:
        a, b, c = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if c < 100:
            c += 2000
        candidates = []
        try:
            candidates.append(date(c, b, a))
        except ValueError:
            pass
        try:
            candidates.append(date(c, a, b))
        except ValueError:
            pass
        return candidates[0] if candidates else None

    m = DATE_PATTERNS[2].search(text)
    if m:
        try:
            return datetime.strptime(
                f"{m.group(1)[:3]} {m.group(2)} {m.group(3)}",
                "%b %d %Y",
            ).date()
        except ValueError:
            return None
    return None


def _iou_or_near(a: list[float], b: list[float], margin: float = 40.0) -> bool:
    ax0, ay0, ax1, ay1 = a
    bx0, by0, bx1, by1 = b
    ax0 -= margin
    ax1 += margin
    ay1 += margin * 2.5
    ay0 -= margin * 0.3
    return not (ax1 < bx0 or bx1 < ax0 or ay1 < by0 or by1 < ay0)


def _rule_hits_for_text(text: str) -> list[tuple[str, str, str]]:
    """Return list of (type, matched_snippet_or_label, severity)."""
    hits: list[tuple[str, str, str]] = []
    seen: set[str] = set()

    for finding_type, pattern, severity in DOCUMENT_FIELD_RULES + MALICIOUS_RULES:
        match = pattern.search(text)
        if not match:
            continue
        key = f"{finding_type}|{match.group(0).lower()}"
        if key in seen:
            continue
        seen.add(key)
        hits.append((finding_type, match.group(0), severity))
    return hits


def _findings_from_text(
    text: str,
    *,
    page: int = 1,
    bbox: list[float] | None = None,
) -> list[Finding]:
    findings: list[Finding] = []
    cleaned = (text or "").strip()
    if not cleaned:
        return findings

    for finding_type, matched, severity in _rule_hits_for_text(cleaned):
        if finding_type.startswith("malicious") or finding_type.startswith("suspicious_"):
            message = f'Suspicious/malicious marker detected: "{matched}" in "{cleaned[:100]}"'
        else:
            message = f'Document field detected ({finding_type.replace("_", " ")}): "{matched}"'

        findings.append(
            Finding(
                type=finding_type,
                message=message,
                severity=severity,
                page=page,
                bbox=bbox,
                text=cleaned,
            )
        )

    # Date checks (expiry / validity / approval/signed dates)
    has_date_context = bool(EXPIRY_CONTEXT.search(cleaned))
    parsed = _parse_date_from_text(cleaned)
    if parsed and has_date_context:
        if parsed < date.today():
            findings.append(
                Finding(
                    type="expired_date",
                    message=f'Expired/past date found: {parsed.isoformat()} in "{cleaned[:120]}"',
                    severity="high",
                    page=page,
                    bbox=bbox,
                    text=cleaned,
                )
            )
        else:
            findings.append(
                Finding(
                    type="expiration_date",
                    message=f'Date field found: {parsed.isoformat()} in "{cleaned[:120]}"',
                    severity="low",
                    page=page,
                    bbox=bbox,
                    text=cleaned,
                )
            )

    return findings


def _is_signature_label(text: str) -> bool:
    return any(pattern.search(text) for pattern in SIGNATURE_GAP_LABELS)


def _analyze_ocr_blocks(blocks: list[dict], page: int = 1) -> list[Finding]:
    findings: list[Finding] = []
    signature_labels: list[dict] = []

    for block in blocks:
        text = (block.get("text") or "").strip()
        bbox = block.get("bbox")
        if not text:
            continue
        findings.extend(_findings_from_text(text, page=page, bbox=bbox))
        if _is_signature_label(text):
            signature_labels.append(block)

        # Neighbor date+expiry pairing for OCR lines that split date from label.
        parsed = _parse_date_from_text(text)
        if parsed and bbox and not EXPIRY_CONTEXT.search(text):
            for other in blocks:
                other_text = other.get("text") or ""
                other_bbox = other.get("bbox")
                if (
                    EXPIRY_CONTEXT.search(other_text)
                    and other_bbox
                    and _iou_or_near(other_bbox, bbox, margin=80)
                ):
                    if parsed < date.today():
                        findings.append(
                            Finding(
                                type="expired_date",
                                message=f"Expired/past date found near date field: {parsed.isoformat()}",
                                severity="high",
                                page=page,
                                bbox=bbox,
                                text=text,
                            )
                        )
                    break

    for label in signature_labels:
        lb = label.get("bbox")
        if not lb:
            continue
        nearby_content = 0
        for block in blocks:
            if block is label:
                continue
            bb = block.get("bbox")
            if not bb:
                continue
            if bb[1] >= lb[1] - 10 and _iou_or_near(lb, bb, margin=55):
                nearby_content += 1
        if nearby_content == 0:
            gap_box = [lb[0], lb[3] + 4, lb[2] + 120, lb[3] + 70]
            findings.append(
                Finding(
                    type="missing_signature",
                    message=f'Possible missing signature near "{label.get("text")}"',
                    severity="high",
                    page=page,
                    bbox=gap_box,
                    text=label.get("text"),
                )
            )

    return findings


def _analyze_plain_text(text: str) -> list[Finding]:
    """Text-only scan for office documents (no visual bounding boxes)."""
    findings: list[Finding] = []
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]

    for line in lines:
        line_findings = _findings_from_text(line, page=1, bbox=None)
        findings.extend(line_findings)

        if _is_signature_label(line):
            compact = re.sub(r"[\s:_-]+", "", line.lower())
            label_only = compact in {
                "signature",
                "esignature",
                "digitalsignature",
                "electronicsignature",
                "authorizedsignature",
                "authorizedsignatory",
                "signhere",
                "sig",
                "parentalsignature",
                "parentsignature",
                "guardiansignature",
                "witnesssignature",
                "applicantsignature",
                "employeesignature",
                "studentsignature",
                "notarysignature",
            } or set(line.strip()) <= {"_", "-", " ", "."}
            if label_only:
                findings.append(
                    Finding(
                        type="missing_signature",
                        message=f'Possible missing signature for label: "{line[:80]}"',
                        severity="high",
                        page=1,
                        text=line,
                    )
                )

    return findings


def _scan_image_file(path: Path, page: int = 1) -> tuple[list[Finding], dict]:
    text, blocks, size = ocr_service.ocr_image_with_boxes(str(path))
    findings = _analyze_ocr_blocks(blocks, page=page)
    meta = {
        "page": page,
        "width": size[0],
        "height": size[1],
        "text_sample": (text or "")[:300],
    }
    return findings, meta


def _scan_pdf(path: Path, max_pages: int = 5) -> tuple[list[Finding], list[dict]]:
    findings: list[Finding] = []
    pages_meta: list[dict] = []
    with pymupdf.open(str(path)) as pdf:
        count = min(len(pdf), max_pages)
        for index in range(count):
            page = pdf[index]
            # Prefer native text positions if rich enough.
            native = (page.get_text("text") or "").strip()
            if len(native) >= 40:
                blocks = []
                data = page.get_text("dict")
                for block in data.get("blocks", []):
                    for line in block.get("lines", []):
                        line_text = "".join(span.get("text", "") for span in line.get("spans", [])).strip()
                        if not line_text:
                            continue
                        x0 = min(span["bbox"][0] for span in line["spans"])
                        y0 = min(span["bbox"][1] for span in line["spans"])
                        x1 = max(span["bbox"][2] for span in line["spans"])
                        y1 = max(span["bbox"][3] for span in line["spans"])
                        blocks.append({"text": line_text, "bbox": [x0, y0, x1, y1]})
                page_findings = _analyze_ocr_blocks(blocks, page=index + 1)
                # Scale bboxes to rendered preview coordinates (2x matrix like render).
                scale = 2.0
                for f in page_findings:
                    if f.bbox:
                        f.bbox = [v * scale for v in f.bbox]
                findings.extend(page_findings)
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                pages_meta.append(
                    {
                        "page": index + 1,
                        "width": pix.width,
                        "height": pix.height,
                        "source": "native_text",
                    }
                )
            else:
                pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
                with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
                    tmp_path = Path(tmp.name)
                try:
                    pix.save(str(tmp_path))
                    page_findings, meta = _scan_image_file(tmp_path, page=index + 1)
                    findings.extend(page_findings)
                    pages_meta.append(
                        {
                            "page": index + 1,
                            "width": meta["width"],
                            "height": meta["height"],
                            "source": "ocr",
                        }
                    )
                finally:
                    tmp_path.unlink(missing_ok=True)
    return findings, pages_meta


def scan_document(document: Document) -> dict[str, Any]:
    path = document_service.document_path(document)
    if not path.exists():
        raise FileNotFoundError("Stored file is missing.")

    kind = preview_service.preview_kind(document)
    findings: list[Finding] = []
    pages: list[dict] = []
    overlay_mode = "none"

    if kind == "image":
        page_findings, meta = _scan_image_file(path, page=1)
        findings = page_findings
        pages = [meta]
        overlay_mode = "image"
    elif kind == "pdf":
        findings, pages = _scan_pdf(path)
        overlay_mode = "pdf"
    elif kind == "docx":
        findings = _analyze_plain_text(extract_docx_plain_text(path))
        overlay_mode = "text"
    elif kind == "xlsx":
        findings = _analyze_plain_text(extract_xlsx_plain_text(path))
        overlay_mode = "text"
    elif kind == "pptx":
        findings = _analyze_plain_text(extract_pptx_plain_text(path))
        overlay_mode = "text"
    else:
        raise ValueError("Scan is not supported for this file type.")

    # Deduplicate similar messages
    unique: list[Finding] = []
    seen: set[str] = set()
    for item in findings:
        key = f"{item.type}|{item.message}|{item.page}"
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)

    return {
        "document_id": document.id,
        "kind": kind,
        "overlay_mode": overlay_mode,
        "pages": pages,
        "findings": [asdict(f) for f in unique],
        "summary": {
            "total": len(unique),
            "high": sum(1 for f in unique if f.severity == "high"),
            "medium": sum(1 for f in unique if f.severity == "medium"),
            "low": sum(1 for f in unique if f.severity == "low"),
        },
    }
