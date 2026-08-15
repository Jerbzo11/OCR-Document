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
    ("missing_signature", _rx(r"\bsignature\s+(?:lacking|missing|required|needed|pending|blank)\b"), "high"),
    ("missing_signature", _rx(r"\blacking\s+(?:a\s+)?signature\b"), "high"),
    ("missing_signature", _rx(r"\b(?:no|without|unsigned)\s+signature\b"), "high"),
    ("missing_signature", _rx(r"\bunsigned\b"), "high"),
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

# Suspicious / potentially malicious / scam markers (case-insensitive).
MALICIOUS_RULES: list[tuple[str, re.Pattern[str], str]] = [
    # URLs / remote payloads
    ("malicious_url", _rx(r"https?://\d{1,3}(?:\.\d{1,3}){3}"), "high"),  # raw IP URL
    ("suspicious_short_url", _rx(r"https?://(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|cutt\.ly)/"), "high"),
    ("malicious_url", _rx(r"\bftp://"), "high"),
    ("malicious_url", _rx(r"\bfile://"), "high"),
    ("suspicious_url", _rx(r"https?://"), "medium"),
    # Dangerous file extensions / payloads
    ("malicious_payload", _rx(r"\.(?:exe|bat|cmd|ps1|vbs|scr|msi|dll|jar|apk|hta|wsf)\b"), "high"),
    # Download / remote execution tooling
    ("malicious_tool", _rx(r"\b(?:wget|curl|powershell|invoke-webrequest|invoke-expression|certutil|bitsadmin|cmd\.exe)\b"), "high"),
    ("malicious_tool", _rx(r"/bin/sh\b|\bbash\s+-c\b"), "high"),
    # Script / XSS style markers
    ("malicious_script", _rx(r"<\s*(?:script|iframe)\b"), "high"),
    ("malicious_script", _rx(r"\bon(?:error|load|click)\s*="), "high"),
    ("malicious_script", _rx(r"\beval\s*\(|\bdocument\.cookie\b|\bjavascript:"), "high"),
    ("malicious_script", _rx(r"\bbase64[,\s_-]?decode\b|\batob\s*\("), "high"),
    # SQL injection-ish (needs SQL keywords combo context handled later for mild ones)
    ("malicious_sql", _rx(r"\b(?:union\s+select|drop\s+table|insert\s+into|or\s+1\s*=\s*1)\b"), "high"),
    # Office macro / social-engineering cues
    ("suspicious_macro", _rx(r"\benable\s+(?:content|macros?)\b"), "high"),
    ("suspicious_macro", _rx(r"\bauto[_-]?open\b|\bdocument_open\b"), "high"),
    ("suspicious_macro", _rx(r"\bmacros?\b"), "medium"),
    # Phishing / scam urgency
    ("scam_urgency", _rx(r"\b(?:act\s+now|urgent(?:ly)?|immediate(?:ly)?|within\s+\d+\s+hours?|account\s+suspend(?:ed|sion)|final\s+notice|limited\s+time)\b"), "high"),
    ("scam_credential", _rx(r"\b(?:verify\s+(?:your\s+)?(?:account|identity|password)|confirm\s+your\s+(?:password|otp|pin)|update\s+your\s+(?:login|billing))\b"), "high"),
    ("scam_credential", _rx(r"\b(?:one[-\s]?time\s+password|\botp\b|\bcvv\b|\bcvc\b|\bssn\b|social\s+security)\b"), "high"),
    ("scam_payment", _rx(r"\b(?:wire\s+transfer|gift\s*cards?|western\s+union|moneygram|crypto(?:currency)?\s+wallet|bitcoin\s+address|send\s+payment\s+now)\b"), "high"),
    ("scam_payment", _rx(r"\b(?:pay\s+now|payment\s+required|overdue\s+invoice|settle\s+immediately)\b"), "medium"),
    ("scam_prize", _rx(r"\b(?:you\s+have\s+won|lottery|jackpot|claim\s+your\s+prize|congratulations[!. ]{0,3}winner)\b"), "high"),
    ("scam_impersonation", _rx(r"\b(?:ceo\s+request|boss\s+asked|do\s+not\s+tell\s+anyone|keep\s+this\s+confidential|ignore\s+previous\s+instructions)\b"), "high"),
    ("scam_impersonation", _rx(r"\b(?:bank\s+security\s+team|it\s+support\s+desk|microsoft\s+support|apple\s+support|bnb\s+support)\b"), "medium"),
    ("scam_remote_access", _rx(r"\b(?:anydesk|teamviewer|remote\s+access|install\s+this\s+app|share\s+your\s+screen)\b"), "high"),
    ("scam_threat", _rx(r"\b(?:legal\s+action|arrest\s+warrant|lawsuit|frozen\s+account|blacklist(?:ed)?)\b"), "medium"),
    ("suspicious_qr", _rx(r"\b(?:scan\s+(?:this\s+)?qr|qr\s*code\s+to\s+(?:pay|login|verify))\b"), "medium"),
]

# Authenticity / forgery cues (fake logos, printed signatures, unofficial docs).
AUTHENTICITY_RULES: list[tuple[str, re.Pattern[str], str]] = [
    ("fake_logo", _rx(r"\b(?:fake|forged|counterfeit|unofficial|copied|stolen|replica|dummy)\s+logos?\b"), "high"),
    ("fake_logo", _rx(r"\blogos?\s+(?:for\s+reference\s+only|not\s+official|placeholder)\b"), "high"),
    ("fake_logo", _rx(r"\b(?:company|agency|government|school)\s+logo\s+(?:inserted|pasted|copied)\b"), "high"),
    ("printed_signature", _rx(r"\b(?:printed|photocopied|xerox(?:ed)?|scanned|computer[-\s]?generated|typed|digital\s+print(?:ed)?)\s+signatures?\b"), "high"),
    ("printed_signature", _rx(r"\bsignatures?\s+(?:printed|photocopied|stamped|facsimile)\b"), "high"),
    ("printed_signature", _rx(r"\b(?:rubber\s+stamp|facsimile\s+signature|stamp\s+signature|/s/\s+[A-Z][a-z]+)\b"), "high"),
    ("printed_signature", _rx(r"\bsgd\.?\b"), "medium"),
    ("fake_qr", _rx(r"\b(?:fake|forged|dummy|sample|demo|unofficial|invalid)\s+qr(?:\s*codes?)?\b"), "high"),
    ("fake_qr", _rx(r"\bqr(?:\s*codes?)?\s+(?:to\s+)?(?:pay|login|verify|claim|download)\b"), "high"),
    ("fake_qr", _rx(r"\b(?:scan\s+(?:the\s+)?qr|scan\s+me)\b"), "medium"),
    ("unofficial_document", _rx(r"\b(?:not\s+an?\s+official|unofficial|non[-\s]?official)\s+(?:document|copy|id|record|form)\b"), "high"),
    ("unofficial_document", _rx(r"\b(?:for\s+(?:sample|demo|training|reference)\s+(?:only|purposes?)|specimen(?:\s+copy)?|void(?:\s+copy)?)\b"), "high"),
    ("unofficial_document", _rx(r"\b(?:not\s+valid\s+for\s+(?:identification|official\s+use)|not\s+for\s+official\s+use)\b"), "high"),
    ("unofficial_document", _rx(r"\b(?:this\s+is\s+(?:a\s+)?(?:sample|draft|copy\s+only)|draft\s+only|watermark:\s*copy)\b"), "high"),
    ("photocopy_not_original", _rx(r"\b(?:photocopy|xerox|scanned\s+copy|not\s+the\s+original|original\s+not\s+presented)\b"), "high"),
    ("forged_document", _rx(r"\b(?:forged|counterfeit|tampered|altered|falsified)\b"), "high"),
    ("edited_image", _rx(r"\b(?:photoshop(?:ped)?|image\s+edited|screenshot\s+only)\b"), "medium"),
    # Filipino authenticity cues
    ("unofficial_document", _rx(r"\b(?:hindi\s+(?:ito\s+)?opisyal|hindi\s+valid|kopya\s+lamang|pekeng\s+(?:dokumento|logo|qr)|huwad)\b"), "high"),
    ("printed_signature", _rx(r"\b(?:imprenta\s+na\s+pirma|nakaprint\s+na\s+pirma|pirma\s+sa\s+xerox)\b"), "high"),
]

# Blank / fill-in signature line patterns
BLANK_SIGNATURE_LINE = _rx(
    r"^(?:x{3,}|_{3,}|\.{3,}|-{3,}|—{2,}|–{2,}|\(\s*sign(?:ature)?\s*here\s*\)|\[\s*sign(?:ature)?\s*\])$"
)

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

    for finding_type, pattern, severity in DOCUMENT_FIELD_RULES + MALICIOUS_RULES + AUTHENTICITY_RULES:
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
        if finding_type.startswith("malicious") or finding_type.startswith("suspicious_") or finding_type.startswith("scam_"):
            message = f'Suspicious/scam marker detected: "{matched}" in "{cleaned[:100]}"'
        elif finding_type.startswith("fake_") or finding_type in {
            "printed_signature",
            "unofficial_document",
            "photocopy_not_original",
            "forged_document",
            "edited_image",
        }:
            message = f'Authenticity risk ({finding_type.replace("_", " ")}): "{matched}"'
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


def _is_signature_label_only(text: str) -> bool:
    """True when the line/cell is basically just a signature label (blank sign area)."""
    cleaned = (text or "").strip()
    if not cleaned:
        return False
    if BLANK_SIGNATURE_LINE.match(cleaned):
        return True
    if not _is_signature_label(cleaned):
        return False
    compact = re.sub(r"[\s:_./\\\-]+", "", cleaned.lower())
    label_tokens = {
        "signature",
        "esignature",
        "digitalsignature",
        "electronicsignature",
        "authorizedsignature",
        "authorizedsignatory",
        "signhere",
        "sig",
        "sign",
        "parentalsignature",
        "parentsignature",
        "guardiansignature",
        "witnesssignature",
        "applicantsignature",
        "employeesignature",
        "studentsignature",
        "notarysignature",
        "signedby",
        "datesigned",
    }
    if compact in label_tokens:
        return True
    # e.g. "Signature:" or "Signature ______"
    if re.fullmatch(
        r"(?:signature|sign\s*here|e-?signature|digital\s+signature|signed\s+by)"
        r"[\s:_./\\\-]*[x_.\-—–]{0,40}",
        cleaned,
        flags=re.I,
    ):
        return True
    return False


def _looks_like_filled_signature(text: str) -> bool:
    """Heuristic: nearby text that may represent a signed name (not blank)."""
    t = (text or "").strip()
    if not t or _is_signature_label(t) or BLANK_SIGNATURE_LINE.match(t):
        return False
    if re.search(r"https?://|@|\d{5,}", t):
        return False
    # 2+ word proper-ish name, or long single token names
    if re.fullmatch(r"[A-Za-z][A-Za-z.'\-]{1,30}(?:\s+[A-Za-z][A-Za-z.'\-]{1,30}){1,3}", t):
        return True
    if re.fullmatch(r"[A-Za-z][A-Za-z.'\-]{5,40}", t):
        return True
    return False


def _analyze_ocr_blocks(blocks: list[dict], page: int = 1) -> list[Finding]:
    findings: list[Finding] = []
    signature_labels: list[dict] = []

    for block in blocks:
        text = (block.get("text") or "").strip()
        bbox = block.get("bbox")
        if not text:
            continue
        findings.extend(_findings_from_text(text, page=page, bbox=bbox))
        if BLANK_SIGNATURE_LINE.match(text):
            findings.append(
                Finding(
                    type="blank_signature_line",
                    message=f'Blank signature line detected: "{text[:80]}"',
                    severity="high",
                    page=page,
                    bbox=bbox,
                    text=text,
                )
            )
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
        label_text = (label.get("text") or "").strip()
        if not lb:
            # Text-only OCR block still report missing if label-only
            if _is_signature_label_only(label_text):
                findings.append(
                    Finding(
                        type="missing_signature",
                        message=f'Possible blank/unsigned signature for "{label_text[:80]}"',
                        severity="high",
                        page=page,
                        text=label_text,
                    )
                )
            continue

        nearby_signed = False
        nearby_any = 0
        for block in blocks:
            if block is label:
                continue
            bb = block.get("bbox")
            if not bb:
                continue
            # Look below / beside the signature label for ink/name content
            below_or_near = bb[1] >= lb[1] - 12 and _iou_or_near(lb, bb, margin=70)
            if not below_or_near:
                continue
            nearby_any += 1
            other_text = (block.get("text") or "").strip()
            if _looks_like_filled_signature(other_text):
                nearby_signed = True
                break
            # Non-label non-blank content near label may be a wet-ink OCR of signature
            if other_text and not _is_signature_label(other_text) and not BLANK_SIGNATURE_LINE.match(other_text):
                if len(other_text) >= 3:
                    nearby_signed = True
                    break

        if not nearby_signed:
            gap_box = [lb[0], lb[3] + 4, max(lb[2] + 140, lb[0] + 160), lb[3] + 78]
            findings.append(
                Finding(
                    type="missing_signature",
                    message=f'Possible blank/missing signature near "{label_text[:80]}"',
                    severity="high",
                    page=page,
                    bbox=gap_box,
                    text=label_text,
                )
            )
        elif nearby_any == 0 and _is_signature_label_only(label_text):
            findings.append(
                Finding(
                    type="missing_signature",
                    message=f'Possible unsigned signature field: "{label_text[:80]}"',
                    severity="high",
                    page=page,
                    bbox=[lb[0], lb[3] + 4, lb[2] + 120, lb[3] + 70],
                    text=label_text,
                )
            )

    blob = "\n".join(
        str(block.get("text") or "")
        for block in blocks
        if (block.get("text") or "").strip()
    )
    findings.extend(_document_level_heuristics(blob, page=page))
    return findings


def _analyze_plain_text(text: str) -> list[Finding]:
    """Text-only scan for office documents (no visual bounding boxes)."""
    findings: list[Finding] = []
    # Also split pipe-joined spreadsheet rows into cell tokens
    raw_lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    tokens: list[str] = []
    for line in raw_lines:
        if " | " in line:
            tokens.extend([part.strip() for part in line.split(" | ") if part.strip()])
        else:
            tokens.append(line)

    for token in tokens:
        findings.extend(_findings_from_text(token, page=1, bbox=None))
        if BLANK_SIGNATURE_LINE.match(token) or _is_signature_label_only(token):
            findings.append(
                Finding(
                    type="missing_signature",
                    message=f'Possible blank/unsigned signature field: "{token[:80]}"',
                    severity="high",
                    page=1,
                    text=token,
                )
            )

    # Whole-document scam combo heuristics
    blob = "\n".join(raw_lines)
    findings.extend(_document_level_heuristics(blob))
    return findings


def _analyze_xlsx_cells(path: Path) -> list[Finding]:
    """
    Cell-aware Excel scan: detect signature labels with empty neighbors
    (blank signature area) and scam text in individual cells.
    """
    from openpyxl import load_workbook

    findings: list[Finding] = []
    wb = load_workbook(filename=str(path), data_only=True, read_only=True)
    try:
        for sheet in wb.worksheets:
            rows: list[list[str]] = []
            for row in sheet.iter_rows(values_only=True, max_col=40):
                values = [str(c).strip() if c is not None else "" for c in row]
                while values and not values[-1]:
                    values.pop()
                if any(values):
                    rows.append(values)
                if len(rows) >= 200:
                    break

            for r_idx, values in enumerate(rows):
                for c_idx, cell in enumerate(values):
                    if not cell:
                        continue
                    findings.extend(_findings_from_text(cell, page=1, bbox=None))

                    if BLANK_SIGNATURE_LINE.match(cell) or _is_signature_label_only(cell):
                        # Check nearby cells for a filled name / content
                        neighbors: list[str] = []
                        for rr in range(max(0, r_idx - 1), min(len(rows), r_idx + 3)):
                            row_vals = rows[rr]
                            for cc in range(max(0, c_idx - 1), min(len(row_vals), c_idx + 3)):
                                if rr == r_idx and cc == c_idx:
                                    continue
                                n = row_vals[cc].strip() if cc < len(row_vals) else ""
                                if n:
                                    neighbors.append(n)
                        signed = any(_looks_like_filled_signature(n) for n in neighbors)
                        if not signed:
                            findings.append(
                                Finding(
                                    type="missing_signature",
                                    message=(
                                        f'Possible blank signature area at sheet "{sheet.title}" '
                                        f'near cell value "{cell[:60]}"'
                                    ),
                                    severity="high",
                                    page=1,
                                    text=cell,
                                )
                            )

        # Document-level heuristics across all extracted text
        blob = extract_xlsx_plain_text(path)
        findings.extend(_document_level_heuristics(blob))
    finally:
        wb.close()
    return findings


def _document_level_heuristics(text: str, page: int = 1) -> list[Finding]:
    findings = _document_level_scam_heuristics(text)
    findings.extend(_document_level_authenticity_heuristics(text, page=page))
    return findings


def _document_level_authenticity_heuristics(text: str, page: int = 1) -> list[Finding]:
    """Combo detectors for fake logos, printed signatures, unofficial copies."""
    findings: list[Finding] = []
    blob = text or ""
    low = blob.lower()
    if not low.strip():
        return findings

    if re.search(r"\blogo\b", low) and re.search(
        r"\b(?:fake|forged|unofficial|copied|placeholder|not\s+official|pekeng)\b", low
    ):
        findings.append(
            Finding(
                type="fake_logo",
                message="Logo mention together with fake/unofficial language — possible fake logo.",
                severity="high",
                page=page,
                text="logo",
            )
        )

    if re.search(r"\bsignature\b|\bpirma\b", low) and re.search(
        r"\b(?:printed|photocopy|xerox|scanned|typed|computer[-\s]?generated|stamp|facsimile)\b",
        low,
    ):
        findings.append(
            Finding(
                type="printed_signature",
                message="Signature language together with printed/photocopy/stamp cues — may not be wet-ink.",
                severity="high",
                page=page,
                text="printed signature",
            )
        )

    if re.search(r"\bqr\b", low) and re.search(
        r"\b(?:pay|login|verify|claim|wallet|bit\.ly|tinyurl|fake|sample|demo)\b", low
    ):
        findings.append(
            Finding(
                type="fake_qr",
                message="QR code combined with pay/login/sample language — review for fake/unofficial QR.",
                severity="high",
                page=page,
                text="QR",
            )
        )

    if re.search(
        r"\b(?:specimen|void|sample\s+only|draft\s+only|not\s+for\s+official\s+use|hindi\s+opisyal)\b",
        low,
    ):
        findings.append(
            Finding(
                type="unofficial_document",
                message="Document marks itself as sample/void/unofficial — not an official record.",
                severity="high",
                page=page,
                text="unofficial",
            )
        )

    if re.search(r"\b(?:photocopy|xerox|scanned\s+copy)\b", low) and re.search(
        r"\b(?:original|official|id|passport|license|certificate)\b", low
    ):
        findings.append(
            Finding(
                type="photocopy_not_original",
                message="Photocopy/xerox of an ID or official record — original may be missing.",
                severity="high",
                page=page,
                text="photocopy",
            )
        )

    return findings


def _document_level_scam_heuristics(text: str) -> list[Finding]:
    """Smarter combo detectors across the whole document text."""
    findings: list[Finding] = []
    blob = text or ""
    low = blob.lower()
    if not low.strip():
        return findings

    url_count = len(re.findall(r"https?://", low))
    if url_count >= 3:
        findings.append(
            Finding(
                type="scam_many_links",
                message=f"Document contains many links ({url_count}) — review for phishing.",
                severity="medium",
                page=1,
                text=f"{url_count} urls",
            )
        )

    if re.search(r"https?://", low) and re.search(
        r"\b(?:password|otp|login|verify|account|wallet|seed\s+phrase)\b", low
    ):
        findings.append(
            Finding(
                type="scam_link_plus_credentials",
                message="Link found together with credential/account language — possible phishing.",
                severity="high",
                page=1,
                text="url+credentials",
            )
        )

    if re.search(r"\b(?:urgent|immediately|act now)\b", low) and re.search(
        r"\b(?:payment|wire|transfer|gift\s*card|bitcoin|crypto)\b", low
    ):
        findings.append(
            Finding(
                type="scam_urgent_payment",
                message="Urgent language combined with payment request — common scam pattern.",
                severity="high",
                page=1,
                text="urgent+payment",
            )
        )

    if re.search(r"\b(?:invoice|billing|payment)\b", low) and re.search(
        r"https?://(?:bit\.ly|tinyurl\.com|t\.co)/|\bpay\s+here\b", low
    ):
        findings.append(
            Finding(
                type="scam_invoice_redirect",
                message="Invoice/billing text with short/redirect payment link — suspicious.",
                severity="high",
                page=1,
                text="invoice+shortlink",
            )
        )

    # Homoglyph / lookalike domains (basic)
    for m in re.finditer(r"https?://([^/\s]+)", blob, flags=re.I):
        host = m.group(1).lower()
        if re.search(r"[а-яА-Я]|rnicrosoft|paypa1|g00gle|faceb00k|app1e\.com", host):
            findings.append(
                Finding(
                    type="scam_lookalike_domain",
                    message=f'Possible lookalike/suspicious domain: "{host}"',
                    severity="high",
                    page=1,
                    text=host,
                )
            )

    return findings


def _subdivide_line_to_letter_boxes(text: str, bbox: list[float]) -> list[dict]:
    """Approximate per-letter boxes by splitting a line bbox (for OCR lines)."""
    if not bbox or len(bbox) < 4:
        return []
    x0, y0, x1, y1 = [float(v) for v in bbox[:4]]
    width = max(1.0, x1 - x0)
    chars = list(text or "")
    if not chars:
        return []
    # Weight spaces as half a letter so letters stay tighter
    weights = [0.45 if ch.isspace() else 1.0 for ch in chars]
    total = sum(weights) or 1.0
    traces: list[dict] = []
    cursor = x0
    for ch, w in zip(chars, weights):
        seg = width * (w / total)
        if not ch.isspace():
            traces.append(
                {
                    "text": ch,
                    "bbox": [cursor, y0, cursor + seg, y1],
                    "level": "letter",
                }
            )
        cursor += seg
    return traces


def _trace_boxes_from_blocks(blocks: list[dict]) -> list[dict]:
    """Build red-trace targets — line boxes only (fast Scan / paint)."""
    traces: list[dict] = []
    for block in blocks or []:
        text = str(block.get("text") or "")
        bbox = block.get("bbox")
        if not bbox or len(bbox) < 4 or not text.strip():
            continue
        clean_bbox = [float(v) for v in bbox[:4]]
        traces.append({"text": text, "bbox": clean_bbox, "level": "line"})
    return traces


def _scan_image_file(path: Path, page: int = 1) -> tuple[list[Finding], dict]:
    text, blocks, size = ocr_service.ocr_image_with_boxes(str(path))
    findings = _analyze_ocr_blocks(blocks, page=page)
    meta = {
        "page": page,
        "width": size[0],
        "height": size[1],
        "text_sample": (text or "")[:300],
        "source": "ocr",
        # Line traces only (avoid huge per-letter payloads)
        "traces": _trace_boxes_from_blocks(blocks),
    }
    return findings, meta


def _pdf_native_letter_traces(page, scale: float = 2.0) -> tuple[list[dict], list[dict]]:
    """
    Line boxes from PyMuPDF (fast). Coordinates scaled to rendered preview pixmap.
    """
    blocks: list[dict] = []
    traces: list[dict] = []
    try:
        data = page.get_text("dict")
    except Exception:
        data = {"blocks": []}

    for block in data.get("blocks", []):
        if block.get("type", 0) != 0:
            continue
        for line in block.get("lines", []):
            spans = line.get("spans", []) or []
            if not spans:
                continue
            line_text = "".join(span.get("text", "") for span in spans).strip()
            if not line_text:
                continue
            x0 = min(span["bbox"][0] for span in spans) * scale
            y0 = min(span["bbox"][1] for span in spans) * scale
            x1 = max(span["bbox"][2] for span in spans) * scale
            y1 = max(span["bbox"][3] for span in spans) * scale
            line_bbox = [x0, y0, x1, y1]
            blocks.append({"text": line_text, "bbox": line_bbox})
            traces.append({"text": line_text, "bbox": line_bbox, "level": "line"})
    return blocks, traces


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
                scale = 2.0
                blocks, traces = _pdf_native_letter_traces(page, scale=scale)
                page_findings = _analyze_ocr_blocks(blocks, page=index + 1)
                for f in page_findings:
                    if f.bbox:
                        f.bbox = [float(v) for v in f.bbox]
                findings.extend(page_findings)
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                pages_meta.append(
                    {
                        "page": index + 1,
                        "width": pix.width,
                        "height": pix.height,
                        "source": "native_text",
                        "blocks": blocks,
                        "traces": traces,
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
                            "blocks": meta.get("blocks") or [],
                            "traces": meta.get("traces") or [],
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
        text_findings = _analyze_plain_text(extract_docx_plain_text(path))
        from app.services.docx_render import try_render_docx_to_pdf

        pdf_path = try_render_docx_to_pdf(path)
        if pdf_path is not None and pdf_path.exists():
            findings, pages = _scan_pdf(pdf_path)
            findings.extend(text_findings)
            overlay_mode = "pdf"
        else:
            findings = text_findings
            overlay_mode = "text"
    elif kind == "xlsx":
        findings = _analyze_xlsx_cells(path)
        overlay_mode = "text"
    elif kind == "pptx":
        findings = _analyze_plain_text(extract_pptx_plain_text(path))
        overlay_mode = "text"
    elif kind == "txt":
        text = path.read_text(encoding="utf-8", errors="replace")
        findings = _analyze_plain_text(text)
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
