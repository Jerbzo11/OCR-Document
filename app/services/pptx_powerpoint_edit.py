from __future__ import annotations

import json
import logging
import shutil
import subprocess
import time
from pathlib import Path

from app.config import settings
from app.services.pptx_render import (
    cached_pdf_path,
    invalidate_pptx_preview_cache,
    powerpoint_available,
)

logger = logging.getLogger(__name__)


def _work_dir(user_id: int, document_id: int) -> Path:
    path = settings.upload_dir / "_ppt_edit" / str(user_id) / str(document_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def working_pptx_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "working.pptx"


def _meta_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "meta.json"


def _powerpoint_exe() -> Path | None:
    candidates = [
        Path(r"C:\Program Files\Microsoft Office\root\Office16\POWERPNT.EXE"),
        Path(r"C:\Program Files (x86)\Microsoft Office\root\Office16\POWERPNT.EXE"),
    ]
    for path in candidates:
        if path.exists():
            return path
    return None


def _write_meta(user_id: int, document_id: int, payload: dict) -> None:
    _meta_path(user_id, document_id).write_text(json.dumps(payload), encoding="utf-8")


def _read_meta(user_id: int, document_id: int) -> dict | None:
    path = _meta_path(user_id, document_id)
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def open_pptx_in_powerpoint(path: Path) -> None:
    path = path.resolve()
    if not path.exists():
        raise FileNotFoundError(str(path))

    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        ppt = win32com.client.Dispatch("PowerPoint.Application")
        ppt.Visible = True
        full = str(path)
        for pres in list(ppt.Presentations):
            try:
                if str(Path(pres.FullName).resolve()).lower() == full.lower():
                    pres.Windows.Item(1).Activate()
                    return
            except Exception:
                continue
        ppt.Presentations.Open(full, ReadOnly=False, Untitled=False, WithWindow=True)
        return
    except Exception as exc:
        logger.info("win32com PowerPoint open failed (%s); falling back to process start", exc)

    exe = _powerpoint_exe()
    if exe is None:
        raise RuntimeError("Microsoft PowerPoint is not installed.")
    subprocess.Popen([str(exe), str(path)], close_fds=True)


def start_ppt_edit_session(
    *,
    user_id: int,
    document_id: int,
    source_path: Path,
    original_filename: str,
) -> dict:
    if not powerpoint_available():
        raise RuntimeError("Microsoft PowerPoint is not available on this computer.")
    if not source_path.exists():
        raise FileNotFoundError("Presentation file is missing.")

    work = working_pptx_path(user_id, document_id)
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
    open_pptx_in_powerpoint(work)
    return {
        "ok": True,
        "mode": "powerpoint_desktop",
        "filename": original_filename,
        "work_size": st.st_size,
        "started_at": meta.get("started_at") or time.time(),
    }


def ppt_edit_status(*, user_id: int, document_id: int) -> dict:
    work = working_pptx_path(user_id, document_id)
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


def snapshot_working_pptx_bytes(*, user_id: int, document_id: int) -> bytes:
    work = working_pptx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active PowerPoint edit session for this document.")

    snap = _work_dir(user_id, document_id) / "snapshot.pptx"
    saved = False
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        ppt = win32com.client.Dispatch("PowerPoint.Application")
        full = str(work.resolve())
        for pres in list(ppt.Presentations):
            try:
                if str(Path(pres.FullName).resolve()).lower() != full.lower():
                    continue
                pres.Save()
                if snap.exists():
                    snap.unlink()
                try:
                    pres.SaveCopyAs(str(snap.resolve()))
                except Exception:
                    shutil.copy2(work, snap)
                saved = True
                break
            except Exception as exc:
                logger.info("PowerPoint SaveCopyAs failed: %s", exc)
    except Exception as exc:
        logger.info("PowerPoint snapshot COM failed: %s", exc)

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
        "Could not autosave the PowerPoint file."
        + (f" ({last_err})" if last_err else "")
    )


def _save_and_close_in_powerpoint(path: Path) -> None:
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        ppt = win32com.client.Dispatch("PowerPoint.Application")
        full = str(path.resolve())
        for pres in list(ppt.Presentations):
            try:
                if str(Path(pres.FullName).resolve()).lower() != full.lower():
                    continue
                pres.Save()
                pres.Close()
                return
            except Exception:
                continue
    except Exception as exc:
        logger.info("Could not save/close via PowerPoint COM: %s", exc)


def read_working_pptx_bytes(*, user_id: int, document_id: int) -> bytes:
    work = working_pptx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active PowerPoint edit session for this document.")
    _save_and_close_in_powerpoint(work)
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
        "Could not read the PowerPoint file. Save and close it in PowerPoint, then try again."
        + (f" ({last_err})" if last_err else "")
    )


def cleanup_ppt_edit_session(*, user_id: int, document_id: int, close_ppt: bool = False) -> None:
    folder = _work_dir(user_id, document_id)
    work = working_pptx_path(user_id, document_id)
    if close_ppt and work.exists():
        _save_and_close_in_powerpoint(work)
    try:
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)
    except Exception:
        pass


def invalidate_ppt_preview_cache(pptx_path: Path) -> None:
    invalidate_pptx_preview_cache(pptx_path)
    try:
        cached = cached_pdf_path(pptx_path)
        cached.unlink(missing_ok=True)
    except Exception:
        pass
