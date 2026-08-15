from __future__ import annotations

import json
import logging
import shutil
import subprocess
import time
from pathlib import Path

from app.config import settings
from app.services.docx_render import cached_pdf_path, word_available

logger = logging.getLogger(__name__)


def _work_dir(user_id: int, document_id: int) -> Path:
    path = settings.upload_dir / "_word_edit" / str(user_id) / str(document_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def working_docx_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "working.docx"


def _meta_path(user_id: int, document_id: int) -> Path:
    return _work_dir(user_id, document_id) / "meta.json"


def _winword_exe() -> Path | None:
    candidates = [
        Path(r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE"),
        Path(r"C:\Program Files (x86)\Microsoft Office\root\Office16\WINWORD.EXE"),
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


def open_docx_in_word(path: Path) -> None:
    """Launch Microsoft Word with the given .docx visible for editing."""
    path = path.resolve()
    if not path.exists():
        raise FileNotFoundError(str(path))

    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        word = win32com.client.Dispatch("Word.Application")
        word.Visible = True
        word.DisplayAlerts = 0
        # Reuse already-open document when possible.
        full = str(path)
        for doc in list(word.Documents):
            try:
                if str(Path(doc.FullName).resolve()).lower() == full.lower():
                    doc.Activate()
                    return
            except Exception:
                continue
        word.Documents.Open(full, ReadOnly=False, AddToRecentFiles=False)
        return
    except Exception as exc:
        logger.info("win32com open failed (%s); falling back to process start", exc)

    exe = _winword_exe()
    if exe is None:
        raise RuntimeError("Microsoft Word is not installed.")
    subprocess.Popen([str(exe), str(path)], close_fds=True)


def start_word_edit_session(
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
    open_docx_in_word(work)
    return {
        "ok": True,
        "mode": "word_desktop",
        "filename": original_filename,
        "work_size": st.st_size,
        "started_at": meta.get("started_at") or time.time(),
    }


def word_edit_status(*, user_id: int, document_id: int) -> dict:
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


def _save_in_word(path: Path) -> bool:
    """Save the open Word document without closing it."""
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        word = win32com.client.Dispatch("Word.Application")
        word.DisplayAlerts = 0
        full = str(path.resolve())
        for doc in list(word.Documents):
            try:
                if str(Path(doc.FullName).resolve()).lower() != full.lower():
                    continue
                doc.Save()
                return True
            except Exception:
                continue
    except Exception as exc:
        logger.info("Could not save via Word COM: %s", exc)
    return False


def snapshot_working_docx_bytes(*, user_id: int, document_id: int) -> bytes:
    """Read current Word edits without closing the document (for autosave)."""
    work = working_docx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active Word edit session for this document.")

    _save_in_word(work)
    last_err: Exception | None = None
    for _ in range(12):
        try:
            data = work.read_bytes()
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
        "Could not autosave the Word file."
        + (f" ({last_err})" if last_err else "")
    )


def _save_and_close_in_word(path: Path) -> None:
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        word = win32com.client.Dispatch("Word.Application")
        full = str(path.resolve())
        for doc in list(word.Documents):
            try:
                if str(Path(doc.FullName).resolve()).lower() != full.lower():
                    continue
                doc.Save()
                doc.Close(SaveChanges=False)
                return
            except Exception:
                continue
    except Exception as exc:
        logger.info("Could not save/close via Word COM: %s", exc)


def read_working_docx_bytes(*, user_id: int, document_id: int) -> bytes:
    work = working_docx_path(user_id, document_id)
    if not work.exists():
        raise FileNotFoundError("No active Word edit session for this document.")

    _save_and_close_in_word(work)

    last_err: Exception | None = None
    for _ in range(20):
        try:
            data = work.read_bytes()
            if len(data) > 0:
                return data
        except Exception as exc:  # PermissionError while Word still locks file
            last_err = exc
            time.sleep(0.35)
    raise RuntimeError(
        "Could not read the Word file. Save and close it in Microsoft Word, then try again."
        + (f" ({last_err})" if last_err else "")
    )


def cleanup_word_edit_session(*, user_id: int, document_id: int, close_word: bool = False) -> None:
    folder = _work_dir(user_id, document_id)
    work = working_docx_path(user_id, document_id)
    if close_word and work.exists():
        _save_and_close_in_word(work)
    try:
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)
    except Exception:
        pass


def invalidate_docx_preview_cache(docx_path: Path) -> None:
    try:
        cached = cached_pdf_path(docx_path)
        cached.unlink(missing_ok=True)
        cached.with_suffix(".part.pdf").unlink(missing_ok=True)
    except Exception:
        pass
