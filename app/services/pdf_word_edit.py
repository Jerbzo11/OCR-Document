from __future__ import annotations

import hashlib
import json
import logging
import shutil
import subprocess
import time
from pathlib import Path

from app.config import settings
from app.services.docx_render import word_available
from app.services.docx_word_edit import (
    _save_and_close_in_word,
    _save_in_word,
    open_docx_in_word,
)

logger = logging.getLogger(__name__)

WD_FORMAT_XML_DOCUMENT = 16
WD_EXPORT_FORMAT_PDF = 17


def _work_dir(user_id: int, document_id: int) -> Path:
    path = settings.upload_dir / "_pdf_edit" / str(user_id) / str(document_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def working_docx_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "working.docx"


def _source_pdf_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "source.pdf"


def _snapshot_pdf_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "snapshot.pdf"


def _meta_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "meta.json"


def _write_meta(user_id: int, document_id: int, payload: dict) -> None:
    _meta_path(user_id, document_id).write_text(
        json.dumps(payload), encoding="utf-8"
    )


def _read_meta(user_id: int, document_id: int) -> dict | None:
    path = _meta_path(user_id, document_id)
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _ps_literal(path: Path) -> str:
    return str(path.resolve()).replace("'", "''")


def _run_powershell(script: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "powershell",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ],
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )


WD_ALERTS_ALL = -1
WD_ALERTS_NONE = 0


def _word_com(*, quiet: bool = True):
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    word = win32com.client.Dispatch("Word.Application")
    word.Visible = True
    word.DisplayAlerts = WD_ALERTS_NONE if quiet else WD_ALERTS_ALL
    return word


def _activate_pdf_document(word, pdf_path: Path):
    """Open a PDF in Word using the PDF converter (not as a native .doc)."""
    pdf_full = str(pdf_path.resolve())
    try:
        word.Options.ConfirmConversions = True
    except Exception:
        pass
    try:
        word.DisplayAlerts = WD_ALERTS_ALL
        return word.Documents.Open(pdf_full)
    except Exception:
        try:
            pv = word.ProtectedViewWindows.Open(pdf_full)
            pv.Edit()
            return word.ActiveDocument
        except Exception:
            pass
        raise


def _convert_pdf_to_docx_win32(pdf_path: Path, docx_path: Path) -> None:
    word = _word_com(quiet=False)
    doc = _activate_pdf_document(word, pdf_path)
    if docx_path.exists():
        try:
            docx_path.unlink()
        except OSError:
            pass
    doc.SaveAs2(str(docx_path.resolve()), FileFormat=WD_FORMAT_XML_DOCUMENT)
    word.DisplayAlerts = WD_ALERTS_NONE


def _convert_pdf_to_docx_powershell(pdf_path: Path, docx_path: Path) -> None:
    pdf = _ps_literal(pdf_path)
    docx = _ps_literal(docx_path)
    script = f"""
$ErrorActionPreference = 'Stop'
$word = $null
try {{
  $word = [Runtime.Interopservices.Marshal]::GetActiveObject('Word.Application')
}} catch {{
  $word = New-Object -ComObject Word.Application
}}
$word.Visible = $true
$word.DisplayAlerts = -1
try {{ $word.Options.ConfirmConversions = $true }} catch {{}}
$docx = '{docx}'
if (Test-Path -LiteralPath $docx) {{ Remove-Item -LiteralPath $docx -Force }}
$pdf = '{pdf}'
$doc = $null
try {{
  $doc = $word.Documents.Open($pdf)
}} catch {{
  $pv = $word.ProtectedViewWindows.Open($pdf)
  $null = $pv.Edit()
  $doc = $word.ActiveDocument
}}
$doc.SaveAs2($docx, 16)
$word.DisplayAlerts = 0
if (-not (Test-Path -LiteralPath $docx)) {{ throw 'Word did not save the converted document.' }}
"""
    completed = _run_powershell(script)
    if completed.returncode != 0 or not docx_path.exists():
        err = (completed.stderr or completed.stdout or "Word PDF conversion failed").strip()
        raise RuntimeError(err[:500])


def _save_session_word_as_docx(work_dir: Path, docx_path: Path) -> None:
    needle = _ps_literal(work_dir).lower()
    docx = _ps_literal(docx_path)
    script = f"""
$ErrorActionPreference = 'Stop'
$word = [Runtime.Interopservices.Marshal]::GetActiveObject('Word.Application')
try {{
  $pv = $word.ActiveProtectedViewWindow
  if ($pv) {{ $null = $pv.Edit() }}
}} catch {{}}
$needle = '{needle}'
$docx = '{docx}'
$doc = $null
foreach ($item in @($word.Documents)) {{
  try {{
    if ($item.FullName.ToLower().Contains($needle)) {{ $doc = $item; break }}
  }} catch {{}}
}}
if (-not $doc) {{ $doc = $word.ActiveDocument }}
if (-not $doc) {{ throw 'No document is open in Word.' }}
$doc.SaveAs2($docx, 16)
if (-not (Test-Path -LiteralPath $docx)) {{ throw 'Word did not save the converted document.' }}
"""
    completed = _run_powershell(script)
    if completed.returncode != 0 or not docx_path.exists():
        err = (completed.stderr or completed.stdout or "Word SaveAs failed").strip()
        raise RuntimeError(err[:400])


def _convert_pdf_via_winword_exe(pdf_path: Path, docx_path: Path) -> None:
    from app.services.docx_word_edit import _winword_exe

    exe = _winword_exe()
    if exe is None:
        raise RuntimeError("Microsoft Word is not installed.")
    subprocess.Popen([str(exe), str(pdf_path.resolve())], close_fds=True)
    deadline = time.time() + 45
    last_err = "Word did not finish opening the PDF."
    while time.time() < deadline:
        try:
            _save_session_word_as_docx(pdf_path.parent, docx_path)
            if docx_path.exists() and docx_path.stat().st_size > 0:
                return
        except Exception as exc:
            last_err = str(exc)
            time.sleep(1.5)
    raise RuntimeError(last_err[:300])


def _stage_source_pdf(user_id: int, document_id: int, source_path: Path) -> Path:
    dest = _source_pdf_path(user_id, document_id)
    try:
        shutil.copy2(source_path, dest)
        return dest
    except PermissionError:
        logger.info("source.pdf is locked; reusing or copying under a new name")
        if dest.exists() and dest.stat().st_size > 0:
            return dest
        alt = _work_dir(user_id, document_id) / f"source_{time.time_ns()}.pdf"
        shutil.copy2(source_path, alt)
        return alt


def _convert_pdf_to_docx(pdf_path: Path, docx_path: Path) -> None:
    try:
        _save_session_word_as_docx(pdf_path.parent, docx_path)
        if docx_path.exists() and docx_path.stat().st_size > 0:
            return
    except Exception as exc:
        logger.info("No usable Word document already open (%s)", exc)
    try:
        _convert_pdf_to_docx_win32(pdf_path, docx_path)
        if docx_path.exists() and docx_path.stat().st_size > 0:
            return
    except Exception as exc:
        logger.info("win32com PDF convert failed (%s); trying PowerShell", exc)
    try:
        _convert_pdf_to_docx_powershell(pdf_path, docx_path)
        if docx_path.exists() and docx_path.stat().st_size > 0:
            return
    except Exception as exc:
        logger.info("PowerShell PDF convert failed (%s); launching WINWORD.EXE", exc)
    try:
        _convert_pdf_via_winword_exe(pdf_path, docx_path)
        if docx_path.exists() and docx_path.stat().st_size > 0:
            return
    except Exception as exc:
        logger.info("WINWORD.EXE PDF convert failed (%s)", exc)
    raise RuntimeError(
        "Microsoft Word could not convert this PDF for editing. "
        "If Word is showing Enable Editing, click it, then try Edit in Word again."
    )


def _export_open_docx_to_pdf_powershell(docx_path: Path, pdf_path: Path) -> bool:
    docx = _ps_literal(docx_path)
    pdf = _ps_literal(pdf_path)
    script = f"""
$ErrorActionPreference = 'Stop'
$word = $null
try {{
  $word = [Runtime.Interopservices.Marshal]::GetActiveObject('Word.Application')
}} catch {{
  $word = New-Object -ComObject Word.Application
}}
$word.DisplayAlerts = 0
$full = '{docx}'.ToLower()
$pdf = '{pdf}'
$found = $false
foreach ($doc in @($word.Documents)) {{
  try {{
    if ($doc.FullName.ToLower() -ne $full) {{ continue }}
    $doc.Save()
    if (Test-Path -LiteralPath $pdf) {{ Remove-Item -LiteralPath $pdf -Force }}
    $doc.ExportAsFixedFormat($pdf, 17)
    $found = $true
    break
  }} catch {{}}
}}
if (-not $found) {{
  $doc = $word.Documents.Open('{docx}', $false, $false, $false)
  try {{
    if (Test-Path -LiteralPath $pdf) {{ Remove-Item -LiteralPath $pdf -Force }}
    $doc.ExportAsFixedFormat($pdf, 17)
  }} finally {{ }}
}}
if (-not (Test-Path -LiteralPath $pdf)) {{ throw 'Word did not export a PDF.' }}
"""
    completed = _run_powershell(script)
    if completed.returncode != 0:
        logger.info(
            "PowerShell PDF export failed: %s",
            (completed.stderr or completed.stdout or "").strip()[:400],
        )
        return False
    return pdf_path.exists() and pdf_path.stat().st_size > 50


def _export_open_docx_to_pdf(docx_path: Path, pdf_path: Path) -> bool:
    try:
        word = _word_com()
        full = str(docx_path.resolve())
        for doc in list(word.Documents):
            try:
                if str(Path(doc.FullName).resolve()).lower() != full.lower():
                    continue
                doc.Save()
                if pdf_path.exists():
                    pdf_path.unlink()
                doc.ExportAsFixedFormat(
                    str(pdf_path.resolve()),
                    WD_EXPORT_FORMAT_PDF,
                )
                if pdf_path.exists() and pdf_path.stat().st_size > 50:
                    return True
            except Exception as exc:
                logger.info("Word PDF export failed: %s", exc)
                continue
    except Exception as exc:
        logger.info("Could not export PDF via Word COM: %s", exc)
    return _export_open_docx_to_pdf_powershell(docx_path, pdf_path)


def start_pdf_edit_session(
    *,
    user_id: int,
    document_id: int,
    source_path: Path,
    original_filename: str,
) -> dict:
    if not word_available():
        raise RuntimeError("Microsoft Word is not available on this computer.")
    if not source_path.exists():
        raise FileNotFoundError("Document file is missing.")

    work = working_docx_path(user_id, document_id)

    if not work.exists():
        source_copy = _stage_source_pdf(user_id, document_id, source_path)
        _convert_pdf_to_docx(source_copy, work)
        if not work.exists() or work.stat().st_size <= 0:
            raise RuntimeError("Microsoft Word could not convert this PDF for editing.")
        st = work.stat()
        meta = {
            "document_id": document_id,
            "user_id": user_id,
            "original_filename": original_filename,
            "started_at": time.time(),
            "source_size": source_path.stat().st_size,
            "work_mtime_ns": st.st_mtime_ns,
            "work_size": st.st_size,
            "last_docx_sha256": _sha256(work),
        }
        _write_meta(user_id, document_id, meta)
    else:
        st = work.stat()
        meta = _read_meta(user_id, document_id) or {
            "document_id": document_id,
            "user_id": user_id,
            "original_filename": original_filename,
        }
        open_docx_in_word(work)

    return {
        "ok": True,
        "mode": "pdf_word_desktop",
        "filename": original_filename,
        "work_size": st.st_size,
        "started_at": meta.get("started_at") or time.time(),
    }


def pdf_edit_status(*, user_id: int, document_id: int) -> dict:
    work = working_docx_path(user_id, document_id)
    meta = _read_meta(user_id, document_id) or {}
    if not work.exists():
        return {"ok": True, "active": False, "dirty": False}
    st = work.stat()
    baseline_mtime = int(meta.get("work_mtime_ns") or 0)
    baseline_size = int(meta.get("work_size") or 0)
    dirty = st.st_mtime_ns != baseline_mtime or st.st_size != baseline_size
    return {
        "ok": True,
        "active": True,
        "dirty": dirty,
        "work_size": st.st_size,
        "filename": meta.get("original_filename") or work.name,
    }


def snapshot_working_pdf_bytes(*, user_id: int, document_id: int) -> bytes:
    work = working_docx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active PDF edit session for this document.")

    _save_in_word(work)
    last_err: Exception | None = None
    for _ in range(12):
        try:
            if work.stat().st_size <= 0:
                time.sleep(0.25)
                continue
            digest = _sha256(work)
            meta = _read_meta(user_id, document_id) or {}
            snap = _snapshot_pdf_path(user_id, document_id)
            source = _source_pdf_path(user_id, document_id)
            if digest == meta.get("last_docx_sha256"):
                if snap.exists() and snap.stat().st_size > 50:
                    return snap.read_bytes()
                if source.exists() and source.stat().st_size > 50:
                    return source.read_bytes()
            if not _export_open_docx_to_pdf(work, snap):
                raise RuntimeError("Could not export the edited file back to PDF.")
            st = work.stat()
            meta["work_mtime_ns"] = st.st_mtime_ns
            meta["work_size"] = st.st_size
            meta["last_docx_sha256"] = digest
            _write_meta(user_id, document_id, meta)
            return snap.read_bytes()
        except Exception as exc:
            last_err = exc
            time.sleep(0.25)
    raise RuntimeError(
        "Could not autosave the PDF."
        + (f" ({last_err})" if last_err else "")
    )


def cleanup_pdf_edit_session(
    *, user_id: int, document_id: int, close_word: bool = False
) -> None:
    folder = _work_dir(user_id, document_id)
    work = working_docx_path(user_id, document_id)
    if close_word and work.exists():
        _save_and_close_in_word(work)
    try:
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)
    except Exception:
        pass
