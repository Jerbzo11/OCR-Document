"""End-to-end smoke test for DocManager (register, upload, extract, search)."""

from __future__ import annotations

import sys
import time
from pathlib import Path

from docx import Document as DocxDocument
from PIL import Image, ImageDraw
import pymupdf
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from app.database import SessionLocal, init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.models.document import Document  # noqa: E402
from app.services.extraction_service import process_document  # noqa: E402


def make_docx(path: Path) -> None:
    doc = DocxDocument()
    doc.add_heading("Quarterly Report", level=1)
    doc.add_paragraph("Project Alpha delivered on schedule with strong results.")
    doc.add_paragraph("Keyword for search: LUMINOUS_WIDGET")
    doc.save(path)


def make_pdf(path: Path) -> None:
    pdf = pymupdf.open()
    page = pdf.new_page()
    page.insert_text((72, 72), "Invoice Summary\nSearch token: NEBULA_INVOICE_42", fontsize=14)
    pdf.save(path)
    pdf.close()


def make_image(path: Path) -> None:
    img = Image.new("RGB", (640, 200), color="white")
    draw = ImageDraw.Draw(img)
    draw.text((40, 70), "HELLO DOCMANAGER OCR", fill="black")
    img.save(path)


def wait_ready(document_id: int, timeout: float = 300.0) -> Document:
    deadline = time.time() + timeout
    while time.time() < deadline:
        db = SessionLocal()
        try:
            doc = db.get(Document, document_id)
            if doc and doc.status in {"ready", "failed"}:
                _ = list(doc.pages)
                db.expunge(doc)
                return doc
        finally:
            db.close()
        time.sleep(1)
    raise TimeoutError(f"Document {document_id} did not finish processing")


def main() -> None:
    init_db()
    fixture_dir = ROOT / "smoke_fixtures"
    fixture_dir.mkdir(exist_ok=True)
    docx_path = fixture_dir / "report.docx"
    pdf_path = fixture_dir / "invoice.pdf"
    img_path = fixture_dir / "hello.png"
    make_docx(docx_path)
    make_pdf(pdf_path)
    make_image(img_path)

    with TestClient(app, raise_server_exceptions=True) as client:
        email = f"smoke_{int(time.time())}@example.com"
        password = "password123"
        reg = client.post(
            "/register",
            data={
                "email": email,
                "username": f"smoke_{int(time.time())}",
                "password": password,
                "password_confirm": password,
            },
            follow_redirects=False,
        )
        assert reg.status_code == 303, reg.text
        assert client.cookies.get("session")

        uploaded_ids: list[int] = []
        for path, mime in [
            (docx_path, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            (pdf_path, "application/pdf"),
            (img_path, "image/png"),
        ]:
            with path.open("rb") as fh:
                resp = client.post(
                    "/api/documents",
                    files={"file": (path.name, fh, mime)},
                    follow_redirects=False,
                )
            assert resp.status_code == 303, resp.text
            assert resp.headers["location"].startswith("/dashboard")
            db = SessionLocal()
            try:
                doc = db.query(Document).order_by(Document.id.desc()).first()
                assert doc is not None
                uploaded_ids.append(doc.id)
                process_document(doc.id)
            finally:
                db.close()

        for doc_id in uploaded_ids:
            doc = wait_ready(doc_id, timeout=30)
            assert doc.status == "ready", f"{doc_id} failed: {doc.error_message}"
            print(f"OK document {doc_id} ({doc.original_filename}) status=ready")

        search = client.get("/dashboard", params={"q": "LUMINOUS_WIDGET"})
        assert search.status_code == 200
        assert "report.docx" in search.text
        assert "Extracted text" not in search.text
        print("OK search found DOCX by content (no content preview shown)")

        search = client.get("/dashboard", params={"q": "NEBULA_INVOICE_42"})
        assert search.status_code == 200
        assert "invoice.pdf" in search.text
        print("OK search found PDF by content")

        detail = client.get(f"/documents/{uploaded_ids[-1]}")
        assert detail.status_code == 200
        assert "Extracted text" not in detail.text
        print("OK detail hides extracted content")

    print("SMOKE TEST PASSED")


if __name__ == "__main__":
    main()
