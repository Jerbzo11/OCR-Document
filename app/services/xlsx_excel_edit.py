from __future__ import annotations

import json
import logging
import shutil
import subprocess
import time
from pathlib import Path

from app.config import settings
from app.services.xlsx_render import cached_pdf_path, excel_available, invalidate_xlsx_preview_cache

logger = logging.getLogger(__name__)


def _work_dir(user_id: int, document_id: int) -> Path:
    path = settings.upload_dir / "_excel_edit" / str(user_id) / str(document_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def working_xlsx_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "working.xlsx"


def _meta_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "meta.json"


def _excel_exe() -> Path | None:
    candidates = [
        Path(r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE"),
        Path(r"C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE"),
    ]
    for path in candidates:
        if path.exists():
            return path
    return None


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


def open_xlsx_in_excel(path: Path) -> None:
    """Launch Microsoft Excel with the given .xlsx visible for editing."""
    path = path.resolve()
    if not path.exists():
        raise FileNotFoundError(str(path))

    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        excel = win32com.client.Dispatch("Excel.Application")
        excel.Visible = True
        excel.DisplayAlerts = False
        full = str(path)
        for wb in list(excel.Workbooks):
            try:
                if str(Path(wb.FullName).resolve()).lower() == full.lower():
                    wb.Activate()
                    return
            except Exception:
                continue
        excel.Workbooks.Open(
            full,
            UpdateLinks=0,
            ReadOnly=False,
            IgnoreReadOnlyRecommended=True,
            Notify=False,
            AddToMru=False,
        )
        return
    except Exception as exc:
        logger.info("win32com Excel open failed (%s); falling back to process start", exc)

    exe = _excel_exe()
    if exe is None:
        raise RuntimeError("Microsoft Excel is not installed.")
    subprocess.Popen([str(exe), str(path)], close_fds=True)


def start_excel_edit_session(
    *,
    user_id: int,
    document_id: int,
    source_path: Path,
    original_filename: str,
) -> dict:
    if not excel_available():
        raise RuntimeError("Microsoft Excel is not available on this computer.")
    if not source_path.exists():
        raise FileNotFoundError("Spreadsheet file is missing.")

    work = working_xlsx_path(user_id, document_id)
    if not work.exists():
        shutil.copy2(source_path, work)
        st = work.stat()
        meta = {
            "document_id": document_id,
            "user_id": user_id,
            "original_filename": original_filename,
            "started_at": time.time(),
            "source_size": source_path.stat().st_size,
            "work_mtime_ns": st.st_mtime_ns,
            "work_size": st.st_size,
        }
        _write_meta(user_id, document_id, meta)
    else:
        st = work.stat()
        meta = _read_meta(user_id, document_id) or {
            "document_id": document_id,
            "user_id": user_id,
            "original_filename": original_filename,
        }
    open_xlsx_in_excel(work)
    return {
        "ok": True,
        "mode": "excel_desktop",
        "filename": original_filename,
        "work_size": st.st_size,
        "started_at": meta.get("started_at") or time.time(),
    }


def excel_edit_status(*, user_id: int, document_id: int) -> dict:
    work = working_xlsx_path(user_id, document_id)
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


def _save_in_excel(path: Path) -> bool:
    """Save the open workbook without closing it."""
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        excel = win32com.client.Dispatch("Excel.Application")
        excel.DisplayAlerts = False
        full = str(path.resolve())
        for wb in list(excel.Workbooks):
            try:
                if str(Path(wb.FullName).resolve()).lower() != full.lower():
                    continue
                wb.Save()
                return True
            except Exception:
                continue
    except Exception as exc:
        logger.info("Could not save via Excel COM: %s", exc)
    return False


def snapshot_working_xlsx_bytes(*, user_id: int, document_id: int) -> bytes:
    """Read current Excel edits without closing the workbook (for autosave)."""
    work = working_xlsx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active Excel edit session for this document.")

    snap = _work_dir(user_id, document_id) / "snapshot.xlsx"
    saved = False
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        excel = win32com.client.Dispatch("Excel.Application")
        excel.DisplayAlerts = False
        full = str(work.resolve())
        for wb in list(excel.Workbooks):
            try:
                if str(Path(wb.FullName).resolve()).lower() != full.lower():
                    continue
                wb.Save()
                if snap.exists():
                    snap.unlink()
                wb.SaveCopyAs(str(snap.resolve()))
                saved = True
                break
            except Exception as exc:
                logger.info("Excel SaveCopyAs failed: %s", exc)
    except Exception as exc:
        logger.info("Excel snapshot COM failed: %s", exc)

    last_err: Exception | None = None
    target = snap if saved and snap.exists() else work
    for _ in range(12):
        try:
            data = target.read_bytes()
            if len(data) > 0:
                st = work.stat()
                meta = _read_meta(user_id, document_id) or {}
                meta["work_mtime_ns"] = st.st_mtime_ns
                meta["work_size"] = st.st_size
                _write_meta(user_id, document_id, meta)
                return data
        except Exception as exc:
            last_err = exc
            time.sleep(0.25)
    raise RuntimeError(
        "Could not autosave the Excel file."
        + (f" ({last_err})" if last_err else "")
    )


def _save_and_close_in_excel(path: Path) -> None:
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        excel = win32com.client.Dispatch("Excel.Application")
        full = str(path.resolve())
        for wb in list(excel.Workbooks):
            try:
                if str(Path(wb.FullName).resolve()).lower() != full.lower():
                    continue
                wb.Save()
                wb.Close(SaveChanges=False)
                return
            except Exception:
                continue
    except Exception as exc:
        logger.info("Could not save/close via Excel COM: %s", exc)


def read_working_xlsx_bytes(*, user_id: int, document_id: int) -> bytes:
    work = working_xlsx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active Excel edit session for this document.")

    _save_and_close_in_excel(work)

    last_err: Exception | None = None
    for _ in range(20):
        try:
            data = work.read_bytes()
            if len(data) > 0:
                return data
        except Exception as exc:
            last_err = exc
            time.sleep(0.35)
    raise RuntimeError(
        "Could not read the Excel file. Save and close it in Microsoft Excel, then try again."
        + (f" ({last_err})" if last_err else "")
    )


def cleanup_excel_edit_session(*, user_id: int, document_id: int, close_excel: bool = False) -> None:
    folder = _work_dir(user_id, document_id)
    work = working_xlsx_path(user_id, document_id)
    if close_excel and work.exists():
        _save_and_close_in_excel(work)
    try:
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)
    except Exception:
        pass


def invalidate_excel_preview_cache(xlsx_path: Path) -> None:
    invalidate_xlsx_preview_cache(xlsx_path)
    try:
        cached = cached_pdf_path(xlsx_path)
        cached.unlink(missing_ok=True)
    except Exception:
        pass
