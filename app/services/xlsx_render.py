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
# Excel ExportAsFixedFormat Type: 0 = xlTypePDF
XL_TYPE_PDF = 0


def _cache_key(path: Path) -> str:
    st = path.stat()
    raw = f"xlsx|{path.resolve()}|{st.st_mtime_ns}|{st.st_size}".encode("utf-8")
    return hashlib.sha1(raw).hexdigest()


def cached_pdf_path(xlsx_path: Path) -> Path:
    _CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return _CACHE_DIR / f"xlsx_{_cache_key(xlsx_path)}.pdf"


def excel_available() -> bool:
    return Path(r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE").exists() or Path(
        r"C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE"
    ).exists()


def invalidate_xlsx_preview_cache(xlsx_path: Path) -> None:
    try:
        cached = cached_pdf_path(xlsx_path)
        cached.unlink(missing_ok=True)
        cached.with_suffix(".part.pdf").unlink(missing_ok=True)
        # also clear legacy key without prefix if present
        legacy = _CACHE_DIR / f"{hashlib.sha1(str(xlsx_path.resolve()).encode()).hexdigest()}.pdf"
        legacy.unlink(missing_ok=True)
    except Exception:
        pass


def _export_with_win32com(xlsx_path: Path, pdf_path: Path) -> None:
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    excel = None
    wb = None
    try:
        excel = win32com.client.DispatchEx("Excel.Application")
        excel.Visible = False
        excel.DisplayAlerts = False
        excel.ScreenUpdating = False
        wb = excel.Workbooks.Open(
            str(xlsx_path.resolve()),
            ReadOnly=True,
            IgnoreReadOnlyRecommended=True,
            Notify=False,
            AddToMru=False,
        )
        # Prefer calculated values when available
        try:
            wb.Application.CalculateFullRebuild()
        except Exception:
            try:
                wb.Application.Calculate()
            except Exception:
                pass
        wb.ExportAsFixedFormat(
            Type=XL_TYPE_PDF,
            Filename=str(pdf_path.resolve()),
            Quality=0,  # xlQualityStandard
            IncludeDocProperties=True,
            IgnorePrintAreas=False,
            OpenAfterPublish=False,
        )
    finally:
        try:
            if wb is not None:
                wb.Close(SaveChanges=False)
        except Exception:
            pass
        try:
            if excel is not None:
                excel.Quit()
        except Exception:
            pass
        try:
            pythoncom.CoUninitialize()
        except Exception:
            pass


def _export_with_powershell(xlsx_path: Path, pdf_path: Path) -> None:
    """Fallback when pywin32 is unavailable."""
    src = str(xlsx_path.resolve()).replace("'", "''")
    dst = str(pdf_path.resolve()).replace("'", "''")
    script = f"""
$ErrorActionPreference = 'Stop'
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = $false
try {{
  $wb = $excel.Workbooks.Open('{src}', $null, $true)
  try {{
    try {{ $excel.CalculateFullRebuild() }} catch {{}}
    $wb.ExportAsFixedFormat(0, '{dst}', 0, $true, $false, $null, $null, $false)
  }} finally {{
    $wb.Close($false)
  }}
}} finally {{
  $excel.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($excel) | Out-Null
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
        err = (completed.stderr or completed.stdout or "Excel export failed").strip()
        raise RuntimeError(err[:500])


def render_xlsx_to_pdf(xlsx_path: Path, *, force: bool = False) -> Path:
    """
    Render a .xlsx to PDF using Microsoft Excel (exact visual layout).
    Returns path to a cached PDF.
    """
    if not xlsx_path.exists():
        raise FileNotFoundError(f"XLSX missing: {xlsx_path}")

    out = cached_pdf_path(xlsx_path)
    if out.exists() and not force:
        return out

    tmp = out.with_suffix(".part.pdf")
    if tmp.exists():
        tmp.unlink(missing_ok=True)

    started = time.time()
    try:
        try:
            import win32com.client  # noqa: F401

            _export_with_win32com(xlsx_path, tmp)
        except Exception as exc:
            logger.info("win32com XLSX render failed (%s); trying PowerShell", exc)
            _export_with_powershell(xlsx_path, tmp)

        if not tmp.exists() or tmp.stat().st_size < 100:
            raise RuntimeError("Excel produced an empty PDF.")
        tmp.replace(out)
        logger.info(
            "Rendered XLSX preview PDF in %.1fs → %s",
            time.time() - started,
            out.name,
        )
        return out
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def try_render_xlsx_to_pdf(xlsx_path: Path) -> Path | None:
    """Best-effort render; returns None when Excel is unavailable or export fails."""
    if sys.platform != "win32":
        return None
    if not excel_available():
        return None
    try:
        return render_xlsx_to_pdf(xlsx_path)
    except Exception as exc:
        logger.warning("XLSX exact preview unavailable: %s", exc)
        return None
