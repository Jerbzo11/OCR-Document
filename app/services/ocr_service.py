from __future__ import annotations

import io
import tempfile
import threading
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

_lock = threading.Lock()
_ocr: Any | None = None

# Cap longest image side before OCR — smaller = much faster on CPU.
MAX_OCR_SIDE = 960


def get_ocr():
    """Lazy-load a single lightweight PaddleOCR instance for the process."""
    global _ocr
    if _ocr is not None:
        return _ocr
    with _lock:
        if _ocr is not None:
            return _ocr
        from paddleocr import PaddleOCR

        # Mobile models are much faster on CPU than the default medium models.
        _ocr = PaddleOCR(
            text_detection_model_name="PP-OCRv5_mobile_det",
            text_recognition_model_name="en_PP-OCRv5_mobile_rec",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            text_det_limit_side_len=736,
            text_det_limit_type="max",
            lang="en",
        )
        return _ocr


def warm_ocr() -> None:
    """Load models + run one tiny predict so the first user Scan is faster."""
    import time

    ocr = get_ocr()
    # 64x64 white JPEG
    img = Image.new("RGB", (64, 64), (255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=70)
    tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
    tmp_path = Path(tmp.name)
    try:
        tmp.write(buf.getvalue())
        tmp.close()
        started = time.time()
        try:
            ocr.predict(str(tmp_path))
        except Exception:
            pass
        # Touch log-friendly timing without requiring logger setup
        _ = time.time() - started
    finally:
        tmp_path.unlink(missing_ok=True)


def prepare_image_jpeg_bytes(image_path: str, max_side: int = MAX_OCR_SIDE) -> tuple[bytes, tuple[int, int]]:
    """Normalize image to JPEG bytes and return (bytes, (width, height))."""
    path = Path(image_path)
    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "P"):
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.getchannel("A"))
            rgb = background
        else:
            rgb = img.convert("RGB")

        width, height = rgb.size
        longest = max(width, height)
        if longest > max_side:
            scale = max_side / float(longest)
            new_size = (max(1, int(width * scale)), max(1, int(height * scale)))
            rgb = rgb.resize(new_size, Image.Resampling.BILINEAR)

        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=82, optimize=True)
        size = rgb.size
        return buf.getvalue(), size


def _prepare_image_for_ocr(image_path: str) -> str:
    """
    Always normalize through Pillow to an RGB JPEG.

    Uploads may be mislabeled (e.g. AVIF/WebP saved as .png). OpenCV/PaddleOCR
    often fail on those, while Pillow can decode them first.
    """
    data, _size = prepare_image_jpeg_bytes(image_path)
    tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
    tmp_path = Path(tmp.name)
    tmp.write(data)
    tmp.close()
    return str(tmp_path)


def _extract_blocks(results: Any) -> list[dict]:
    """Extract [{text, bbox}] from PaddleOCR predict results."""
    blocks: list[dict] = []
    for res in results or []:
        texts = None
        polys = None
        if hasattr(res, "rec_texts"):
            texts = list(getattr(res, "rec_texts") or [])
            polys = getattr(res, "dt_polys", None) or getattr(res, "rec_polys", None)
        elif isinstance(res, dict):
            payload = res.get("res") if isinstance(res.get("res"), dict) else res
            texts = payload.get("rec_texts")
            polys = payload.get("dt_polys") or payload.get("rec_polys")

        if not texts:
            continue
        for idx, text in enumerate(texts):
            if not text:
                continue
            bbox = None
            if polys is not None and idx < len(polys):
                bbox = _poly_to_bbox(polys[idx])
            blocks.append({"text": str(text), "bbox": bbox})
    return blocks


def _poly_to_bbox(poly: Any) -> list[float] | None:
    try:
        points = poly.tolist() if hasattr(poly, "tolist") else poly
        xs = [float(p[0]) for p in points]
        ys = [float(p[1]) for p in points]
        return [min(xs), min(ys), max(xs), max(ys)]
    except Exception:  # noqa: BLE001
        return None


def _extract_texts(results: Any) -> list[str]:
    return [b["text"] for b in _extract_blocks(results)]


def ocr_image(image_path: str) -> str:
    ocr = get_ocr()
    prepared = _prepare_image_for_ocr(image_path)
    try:
        results = ocr.predict(prepared)
        return "\n".join(_extract_texts(results)).strip()
    finally:
        Path(prepared).unlink(missing_ok=True)


def ocr_image_with_boxes(image_path: str) -> tuple[str, list[dict], tuple[int, int]]:
    """
    OCR an image and return:
    - full text
    - blocks with bounding boxes in prepared-image coordinates
    - (width, height) of the prepared image used for OCR
    """
    ocr = get_ocr()
    data, size = prepare_image_jpeg_bytes(image_path)
    tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
    tmp_path = Path(tmp.name)
    try:
        tmp.write(data)
        tmp.close()
        results = ocr.predict(str(tmp_path))
        blocks = _extract_blocks(results)
        text = "\n".join(b["text"] for b in blocks).strip()
        return text, blocks, (int(size[0]), int(size[1]))
    finally:
        tmp_path.unlink(missing_ok=True)
