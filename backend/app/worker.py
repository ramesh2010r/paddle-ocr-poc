"""OCR worker process.

Each worker is a separate OS process (spawned, not forked) that loads
PaddleOCR once, runs warm-up inferences, then pulls files from a shared task
queue until it receives None.

Messages sent to the parent on result_q:
    ("ready",  worker_id, pid, {load_ms, warmup_ms})
    ("result", worker_id, task_id, record)
    ("fatal",  worker_id, error_text)
"""

from __future__ import annotations

import hashlib
import os
import time
import traceback
from pathlib import Path

THREAD_ENV = ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS")


def _set_thread_env(n: int) -> None:
    # Must happen before numpy / paddle are imported in this process.
    for k in THREAD_ENV:
        os.environ[k] = str(n)


def build_ocr(cfg: dict):
    from paddleocr import PaddleOCR

    if cfg.get("engine") == "onnxruntime":
        engine_kwargs = {
            "engine": "onnxruntime",
            "engine_config": {"intra_op_num_threads": cfg["cpu_threads"], "inter_op_num_threads": 1},
        }
    else:
        engine_kwargs = {
            "enable_mkldnn": cfg["enable_mkldnn"],
            "mkldnn_cache_capacity": cfg["mkldnn_cache_capacity"],
            "cpu_threads": cfg["cpu_threads"],
        }

    return PaddleOCR(
        text_detection_model_name=cfg["det_model"],
        text_recognition_model_name=cfg["rec_model"],
        use_doc_orientation_classify=cfg["use_doc_orientation_classify"],
        use_doc_unwarping=cfg["use_doc_unwarping"],
        use_textline_orientation=cfg["use_textline_orientation"],
        text_det_limit_type=cfg["text_det_limit_type"],
        text_det_limit_side_len=cfg["text_det_limit_side_len"],
        text_det_thresh=cfg["text_det_thresh"],
        text_det_box_thresh=cfg["text_det_box_thresh"],
        text_det_unclip_ratio=cfg["text_det_unclip_ratio"],
        text_rec_score_thresh=cfg["text_rec_score_thresh"],
        text_recognition_batch_size=cfg["text_recognition_batch_size"],
        device="cpu",
        **engine_kwargs,
    )


def warmup_image():
    """Synthetic invoice-like image so warm-up needs no user file."""
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", (1240, 1754), "white")
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.load_default(size=30)
    except TypeError:
        font = ImageFont.load_default()
    lines = [
        "TAX INVOICE", "Invoice No: WARM-0001", "Date: 01/01/2026",
        "Item            Qty     Rate      Amount", "Widget A         2     100.00    200.00",
        "Widget B         5      20.00    100.00", "Subtotal                         300.00",
        "GST 18%                           54.00", "Total                            354.00",
    ]
    y = 120
    for ln in lines:
        d.text((100, y), ln, fill="black", font=font)
        y += 90
    return np.ascontiguousarray(np.asarray(img)[:, :, ::-1])


def _get(res, key):
    try:
        v = res[key]
    except (KeyError, TypeError):
        v = getattr(res, "json", {}).get("res", {}).get(key) if hasattr(res, "json") else None
    return v if v is not None else []


def run_ocr(ocr, img) -> tuple[list[str], list[float], list[list[float]]]:
    out = ocr.predict(img)
    res = out[0] if isinstance(out, list) else next(iter(out))
    texts = [str(t) for t in _get(res, "rec_texts")]
    scores = [float(s) for s in _get(res, "rec_scores")]
    boxes_raw = _get(res, "rec_boxes")
    boxes = [list(map(float, b)) for b in boxes_raw] if len(boxes_raw) else []
    if len(boxes) != len(texts):
        boxes = []
    return texts, scores, boxes


def group_lines(texts: list[str], boxes: list[list[float]]) -> list[str]:
    """Merge text boxes that sit on the same visual line, left to right.

    PaddleOCR returns one entry per detected box; a single invoice row often
    yields several boxes. Grouping makes the text read like the document.
    """
    if not boxes:
        return [t for t in texts if t.strip()]
    items = []
    for t, (x0, y0, x1, y1) in zip(texts, boxes):
        if t.strip():
            items.append((t, x0, y0, x1, y1))
    if not items:
        return []
    heights = sorted(it[4] - it[2] for it in items)
    med_h = max(heights[len(heights) // 2], 1.0)
    items.sort(key=lambda it: (it[2] + it[4]) / 2)
    lines: list[list] = []
    for it in items:
        cy = (it[2] + it[4]) / 2
        if lines:
            last = lines[-1]
            lcy = sum((b[2] + b[4]) / 2 for b in last) / len(last)
            if abs(cy - lcy) <= med_h * 0.5:
                last.append(it)
                continue
        lines.append([it])
    return [" ".join(b[0] for b in sorted(ln, key=lambda b: b[1])) for ln in lines]


def process_file(ocr, path: Path, cfg: dict, low_conf: float) -> dict:
    from .document import iter_pages

    pages = []
    all_scores: list[float] = []
    for img, read_ms in iter_pages(path, cfg["pdf_dpi"], cfg["max_pages"], cfg["max_image_side"]):
        t = time.perf_counter()
        texts, scores, boxes = run_ocr(ocr, img)
        ocr_ms = (time.perf_counter() - t) * 1000
        lines = group_lines(texts, boxes)
        all_scores.extend(scores)
        pages.append({
            "width": int(img.shape[1]),
            "height": int(img.shape[0]),
            "read_ms": round(read_ms, 2),
            "ocr_ms": round(ocr_ms, 2),
            "boxes": len(texts),
            "low_conf": sum(1 for s in scores if s < low_conf),
            "text": "\n".join(lines),
        })
    full = "\n".join(p["text"] for p in pages)
    return {
        "pages": pages,
        "page_count": len(pages),
        "read_ms": round(sum(p["read_ms"] for p in pages), 2),
        "ocr_ms": round(sum(p["ocr_ms"] for p in pages), 2),
        "boxes": sum(p["boxes"] for p in pages),
        "chars": len(full),
        "mean_conf": round(sum(all_scores) / len(all_scores), 4) if all_scores else None,
        "min_conf": round(min(all_scores), 4) if all_scores else None,
        "low_conf": sum(p["low_conf"] for p in pages),
        "text_hash": hashlib.sha256(full.encode("utf-8")).hexdigest()[:16],
        "full_text": full,
    }


def worker_main(worker_id: int, cfg: dict, testing: dict, task_q, result_q, mode: str = "work") -> None:
    _set_thread_env(cfg["cpu_threads"])
    try:
        t0 = time.perf_counter()
        ocr = build_ocr(cfg)
        load_ms = (time.perf_counter() - t0) * 1000
        if mode == "prepare":
            result_q.put(("ready", worker_id, os.getpid(), {"load_ms": round(load_ms, 1), "warmup_ms": []}))
            return
        warm = []
        if testing["warmup_runs"]:
            img = warmup_image()
            for _ in range(testing["warmup_runs"]):
                t = time.perf_counter()
                run_ocr(ocr, img)
                warm.append(round((time.perf_counter() - t) * 1000, 1))
        result_q.put(("ready", worker_id, os.getpid(), {"load_ms": round(load_ms, 1), "warmup_ms": warm}))
    except Exception:
        result_q.put(("fatal", worker_id, traceback.format_exc()))
        return

    low_conf = testing["low_conf_threshold"]
    while True:
        task = task_q.get()
        if task is None:
            break
        task_id, path, enqueue_ts = task
        start = time.time()
        t = time.perf_counter()
        try:
            rec = process_file(ocr, Path(path), cfg, low_conf)
            rec["error"] = None
        except Exception as e:
            rec = {"error": f"{type(e).__name__}: {e}", "pages": [], "page_count": 0}
        rec["total_ms"] = round((time.perf_counter() - t) * 1000, 2)
        rec["queue_ms"] = round((start - enqueue_ts) * 1000, 2)
        rec["started_at"] = start
        result_q.put(("result", worker_id, task_id, rec))
