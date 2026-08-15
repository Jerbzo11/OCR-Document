from __future__ import annotations

import hashlib
import logging
import subprocess
import sys
import time
from pathlib import Path

from app.config import settings

logger = logging.getLogger(__name__)

_CACHE_DIR = settings.upload_dir / "_preview_cache"
WD_FORMAT_PDF = 17


def _cache_key(path: Path) -> str:
    st = path.stat()
    raw = f"{path.resolve()}|{st.st_mtime_ns}|{st.st_size}".encode("utf-8")
    return hashlib.sha1(raw).hexdigest()


def cached_pdf_path(docx_path: Path) -> Path:
    _CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return _CACHE_DIR / f"{_cache_key(docx_path)}.pdf"


def word_available() -> bool:
    return Path(r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE").exists() or Path(
        r"C:\Program Files (x86)\Microsoft Office\root\Office16\WINWORD.EXE"
    ).exists()


def _export_with_win32com(docx_path: Path, pdf_path: Path) -> None:
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    word = None
    doc = None
    try:
        word = win32com.client.DispatchEx("Word.Application")
        word.Visible = False
        word.DisplayAlerts = 0
        doc = word.Documents.Open(
            str(docx_path.resolve()),
            ReadOnly=True,
            AddToRecentFiles=False,
            Visible=False,
        )
        # 17 = wdFormatPDF
        doc.SaveAs(str(pdf_path.resolve()), FileFormat=WD_FORMAT_PDF)
    finally:
        try:
            if doc is not None:
                doc.Close(False)
        except Exception:
            pass
        try:
            if word is not None:
                word.Quit()
        except Exception:
            pass
        try:
            pythoncom.CoUninitialize()
        except Exception:
            pass


def _export_with_powershell(docx_path: Path, pdf_path: Path) -> None:
    """Fallback when pywin32 is unavailable."""
    script = f"""
$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
try {{
  $doc = $word.Documents.Open('{str(docx_path.resolve()).replace("'", "''")}', $false, $true)
  try {{
    $null = [ref]17
    $doc.SaveAs([ref]'{str(pdf_path.resolve()).replace("'", "''")}', [ref]17)
  }} finally {{
    $doc.Close($false)
  }}
}} finally {{
  $word.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null
}}
"""
    completed = subprocess.run(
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
    if completed.returncode != 0 or not pdf_path.exists():
        err = (completed.stderr or completed.stdout or "Word export failed").strip()
        raise RuntimeError(err[:500])


def render_docx_to_pdf(docx_path: Path, *, force: bool = False) -> Path:
    """
    Render a .docx to PDF using Microsoft Word (exact visual layout).
    Returns path to a cached PDF.
    """
    if not docx_path.exists():
        raise FileNotFoundError(f"DOCX missing: {docx_path}")

    out = cached_pdf_path(docx_path)
    if out.exists() and not force:
        return out

    tmp = out.with_suffix(".part.pdf")
    if tmp.exists():
        tmp.unlink(missing_ok=True)

    started = time.time()
    try:
        try:
            import win32com.client  # noqa: F401

            _export_with_win32com(docx_path, tmp)
        except Exception as exc:
            logger.info("win32com DOCX render failed (%s); trying PowerShell", exc)
            _export_with_powershell(docx_path, tmp)

        if not tmp.exists() or tmp.stat().st_size < 100:
            raise RuntimeError("Word produced an empty PDF.")
        tmp.replace(out)
        logger.info(
            "Rendered DOCX preview PDF in %.1fs → %s",
            time.time() - started,
            out.name,
        )
        return out
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def try_render_docx_to_pdf(
    docx_path: Path, *, timeout_sec: float | None = 20
) -> Path | None:
    """Best-effort render; returns None when Word is unavailable or export fails."""
    if sys.platform != "win32":
        return None
    if not word_available():
        return None
    cached = cached_pdf_path(docx_path)
    if cached.exists():
        return cached
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout

    try:
        if timeout_sec is None:
            return render_docx_to_pdf(docx_path)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(render_docx_to_pdf, docx_path)
            return future.result(timeout=timeout_sec)
    except FuturesTimeout:
        logger.warning("DOCX PDF preview timed out after %.0fs", timeout_sec or 0)
        return None
    except Exception as exc:
        logger.warning("DOCX exact preview unavailable: %s", exc)
        return None
