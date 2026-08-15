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
# ppFixedFormatTypePDF = 2
PP_FIXED_PDF = 2
# ppSaveAsPDF = 32
PP_SAVE_AS_PDF = 32


def _cache_key(path: Path) -> str:
    st = path.stat()
    raw = f"pptx|{path.resolve()}|{st.st_mtime_ns}|{st.st_size}".encode("utf-8")
    return hashlib.sha1(raw).hexdigest()


def cached_pdf_path(pptx_path: Path) -> Path:
    _CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return _CACHE_DIR / f"pptx_{_cache_key(pptx_path)}.pdf"


def powerpoint_available() -> bool:
    return Path(r"C:\Program Files\Microsoft Office\root\Office16\POWERPNT.EXE").exists() or Path(
        r"C:\Program Files (x86)\Microsoft Office\root\Office16\POWERPNT.EXE"
    ).exists()


def invalidate_pptx_preview_cache(pptx_path: Path) -> None:
    try:
        cached = cached_pdf_path(pptx_path)
        cached.unlink(missing_ok=True)
        cached.with_suffix(".part.pdf").unlink(missing_ok=True)
    except Exception:
        pass


def _export_with_win32com(pptx_path: Path, pdf_path: Path) -> None:
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    ppt = None
    pres = None
    try:
        ppt = win32com.client.DispatchEx("PowerPoint.Application")
        # Visible must be True on some Office builds or Open fails.
        try:
            ppt.Visible = True
        except Exception:
            pass
        ppt.DisplayAlerts = 1  # ppAlertsNone = 1
        pres = ppt.Presentations.Open(
            str(pptx_path.resolve()),
            ReadOnly=True,
            Untitled=False,
            WithWindow=False,
        )
        try:
            pres.ExportAsFixedFormat(
                str(pdf_path.resolve()),
                PP_FIXED_PDF,
            )
        except Exception:
            pres.SaveAs(str(pdf_path.resolve()), PP_SAVE_AS_PDF)
    finally:
        try:
            if pres is not None:
                pres.Close()
        except Exception:
            pass
        try:
            if ppt is not None:
                ppt.Quit()
        except Exception:
            pass
        try:
            pythoncom.CoUninitialize()
        except Exception:
            pass


def _export_with_powershell(pptx_path: Path, pdf_path: Path) -> None:
    src = str(pptx_path.resolve()).replace("'", "''")
    dst = str(pdf_path.resolve()).replace("'", "''")
    script = f"""
$ErrorActionPreference = 'Stop'
$ppt = New-Object -ComObject PowerPoint.Application
try {{ $ppt.Visible = $true }} catch {{}}
try {{
  $pres = $ppt.Presentations.Open('{src}', $true, $false, $false)
  try {{
    try {{
      $pres.ExportAsFixedFormat('{dst}', 2)
    }} catch {{
      $pres.SaveAs('{dst}', 32)
    }}
  }} finally {{
    $pres.Close()
  }}
}} finally {{
  $ppt.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($ppt) | Out-Null
}}
"""
    subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
        check=True,
        capture_output=True,
        text=True,
        timeout=120,
    )


def render_pptx_to_pdf(pptx_path: Path, *, force: bool = False) -> Path:
    if not pptx_path.exists():
        raise FileNotFoundError(f"PPTX missing: {pptx_path}")
    out = cached_pdf_path(pptx_path)
    if out.exists() and not force:
        return out
    tmp = out.with_suffix(".part.pdf")
    if tmp.exists():
        tmp.unlink(missing_ok=True)
    started = time.time()
    try:
        try:
            import win32com.client  # noqa: F401

            _export_with_win32com(pptx_path, tmp)
        except Exception as exc:
            logger.info("win32com PPTX render failed (%s); trying PowerShell", exc)
            _export_with_powershell(pptx_path, tmp)
        if not tmp.exists() or tmp.stat().st_size < 100:
            raise RuntimeError("PowerPoint produced an empty PDF.")
        tmp.replace(out)
        logger.info("Rendered PPTX preview PDF in %.1fs → %s", time.time() - started, out.name)
        return out
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def try_render_pptx_to_pdf(
    pptx_path: Path, *, timeout_sec: float | None = 20
) -> Path | None:
    if sys.platform != "win32":
        return None
    if not powerpoint_available():
        return None
    cached = cached_pdf_path(pptx_path)
    if cached.exists():
        return cached
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout

    try:
        if timeout_sec is None:
            return render_pptx_to_pdf(pptx_path)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(render_pptx_to_pdf, pptx_path)
            return future.result(timeout=timeout_sec)
    except FuturesTimeout:
        logger.warning("PPTX PDF preview timed out after %.0fs", timeout_sec or 0)
        return None
    except Exception as exc:
        logger.warning("PPTX exact preview unavailable: %s", exc)
        return None
