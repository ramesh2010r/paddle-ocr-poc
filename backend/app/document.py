"""Turn an input file (PDF / JPG / PNG) into page images for OCR."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Iterator

import numpy as np

DOC_EXTS = {".pdf", ".jpg", ".jpeg", ".png"}
GT_EXTS = {".txt"}

_MAGIC = {
    ".pdf": [b"%PDF"],
    ".png": [b"\x89PNG\r\n\x1a\n"],
    ".jpg": [b"\xff\xd8\xff"],
    ".jpeg": [b"\xff\xd8\xff"],
}


def check_magic(ext: str, head: bytes) -> bool:
    sigs = _MAGIC.get(ext)
    if not sigs:
        return True
    if ext == ".pdf":
        # Some PDFs have junk bytes before the header; the spec allows it within 1 KB.
        return b"%PDF" in head[:1024]
    return any(head.startswith(s) for s in sigs)


def _downscale(arr: np.ndarray, max_side: int) -> np.ndarray:
    if not max_side:
        return arr
    h, w = arr.shape[:2]
    m = max(h, w)
    if m <= max_side:
        return arr
    from PIL import Image

    scale = max_side / m
    img = Image.fromarray(arr)
    img = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    return np.asarray(img)


def pdf_page_count(path: Path) -> int:
    import fitz

    with fitz.open(path) as doc:
        return doc.page_count


def iter_pages(path: Path, dpi: int, max_pages: int = 0, max_side: int = 0) -> Iterator[tuple[np.ndarray, float]]:
    """Yield (BGR uint8 image, read_ms) per page.

    read_ms covers decoding / rendering only, so it can be reported separately
    from OCR time.
    """
    ext = path.suffix.lower()
    if ext == ".pdf":
        import fitz

        t0 = time.perf_counter()
        doc = fitz.open(path)
        open_ms = (time.perf_counter() - t0) * 1000
        try:
            n = doc.page_count if not max_pages else min(doc.page_count, max_pages)
            for i in range(n):
                t = time.perf_counter()
                page = doc.load_page(i)
                pix = page.get_pixmap(dpi=dpi, alpha=False, colorspace=fitz.csRGB)
                rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]
                rgb = _downscale(rgb, max_side)
                bgr = np.ascontiguousarray(rgb[:, :, ::-1])
                ms = (time.perf_counter() - t) * 1000 + (open_ms if i == 0 else 0)
                yield bgr, ms
        finally:
            doc.close()
    elif ext in (".jpg", ".jpeg", ".png"):
        from PIL import Image, ImageOps

        t = time.perf_counter()
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im)
            rgb = np.asarray(im.convert("RGB"))
        rgb = _downscale(rgb, max_side)
        bgr = np.ascontiguousarray(rgb[:, :, ::-1])
        yield bgr, (time.perf_counter() - t) * 1000
    else:
        raise ValueError(f"unsupported file type {ext}")


def render_preview_png(path: Path, page_index: int, dpi: int = 110, max_side: int = 1600) -> bytes:
    """PNG of one page, used by the UI's file viewer."""
    import io

    from PIL import Image, ImageOps

    ext = path.suffix.lower()
    if ext == ".pdf":
        import fitz

        with fitz.open(path) as doc:
            if page_index < 0 or page_index >= doc.page_count:
                raise IndexError("page out of range")
            pix = doc.load_page(page_index).get_pixmap(dpi=dpi, alpha=False)
            img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    else:
        if page_index != 0:
            raise IndexError("page out of range")
        with Image.open(path) as im:
            img = ImageOps.exif_transpose(im).convert("RGB")
    img.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def pdf_text_layer(path: Path) -> str:
    """Embedded text of a digital PDF, one line per text line, pages separated by a blank line."""
    import fitz

    out = []
    with fitz.open(path) as doc:
        for page in doc:
            lines = []
            # sort=True orders blocks top-left to bottom-right, closer to OCR reading order.
            for line in page.get_text("text", sort=True).splitlines():
                line = " ".join(line.split())
                if line:
                    lines.append(line)
            out.append("\n".join(lines))
    return "\n\n".join(out).strip()
