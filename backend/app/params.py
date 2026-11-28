"""Parameter definitions for the two panels: configuration and testing.

Every parameter declares which group it starts in (general or advanced). The
user can move parameters between groups; that layout is stored separately
(see layout.py) and never changes a parameter's meaning or default.
"""

from __future__ import annotations

from typing import Any

DET_MODELS = [
    "PP-OCRv6_tiny_det",
    "PP-OCRv6_small_det",
    "PP-OCRv6_medium_det",
    "PP-OCRv5_mobile_det",
    "PP-OCRv5_server_det",
    "PP-OCRv4_mobile_det",
    "PP-OCRv4_server_det",
]

REC_MODELS = [
    "PP-OCRv6_tiny_rec",
    "PP-OCRv6_small_rec",
    "PP-OCRv6_medium_rec",
    "PP-OCRv5_mobile_rec",
    "PP-OCRv5_server_rec",
    "en_PP-OCRv5_mobile_rec",
    "PP-OCRv4_mobile_rec",
    "PP-OCRv4_server_rec",
]


def _p(key, label, type_, default, group, help_, **extra) -> dict[str, Any]:
    d = {
        "key": key,
        "label": label,
        "type": type_,
        "default": default,
        "default_group": group,
        "help": help_,
    }
    d.update(extra)
    return d


CONFIG_PARAMS: list[dict[str, Any]] = [
    _p("workers", "Parallel workers", "int", 2, "general",
       "Number of OCR worker processes. Each loads its own copy of the models.",
       min=1, max=64),
    _p("cpu_threads", "CPU threads per worker", "int", 2, "general",
       "Inference threads inside each worker. Keep workers x threads at or below the available cores.",
       min=1, max=64),
    _p("det_model", "Detection model", "select", "PP-OCRv6_small_det", "general",
       "Finds text regions. Larger tiers are slower and usually more accurate.",
       options=DET_MODELS),
    _p("rec_model", "Recognition model", "select", "PP-OCRv6_small_rec", "general",
       "Reads the text inside each detected region.",
       options=REC_MODELS),
    _p("engine", "Inference engine", "select", "paddle_static", "general",
       "paddle_static: standard PaddlePaddle inference. onnxruntime: same models exported to ONNX "
       "(downloaded separately on first use); often much faster on ARM CPUs such as Apple Silicon and AWS Graviton.",
       options=["paddle_static", "onnxruntime"]),
    _p("pdf_dpi", "PDF render DPI", "int", 150, "general",
       "Resolution used to rasterise PDF pages. Higher means larger images and slower OCR.",
       min=50, max=600),
    _p("enable_mkldnn", "MKL-DNN (oneDNN) acceleration", "bool", True, "advanced",
       "Paddle engine only. CPU acceleration library for x86; no effect on ARM."),
    _p("mkldnn_cache_capacity", "MKL-DNN shape cache", "int", 10, "advanced",
       "Paddle engine only. Number of input shapes oneDNN caches. Invoices of varied sizes may benefit from more.",
       min=1, max=200),
    _p("text_det_limit_type", "Detection resize mode", "select", "max", "advanced",
       "'max': shrink so the longest side is at most the limit. 'min': grow so the shortest side is at least the limit.",
       options=["max", "min"]),
    _p("text_det_limit_side_len", "Detection side limit (px)", "int", 960, "advanced",
       "Side length used with the resize mode above. Strongly affects detection time.",
       min=32, max=4096),
    _p("text_recognition_batch_size", "Recognition batch size", "int", 6, "advanced",
       "Text lines recognised per batch.",
       min=1, max=64),
    _p("text_det_thresh", "Detection pixel threshold", "float", 0.3, "advanced",
       "Pixel score threshold for text in the detection map.",
       min=0.0, max=1.0, step=0.05),
    _p("text_det_box_thresh", "Detection box threshold", "float", 0.6, "advanced",
       "Minimum average score for a detected box to be kept.",
       min=0.0, max=1.0, step=0.05),
    _p("text_det_unclip_ratio", "Detection unclip ratio", "float", 1.5, "advanced",
       "How much detected boxes are expanded.",
       min=0.5, max=4.0, step=0.1),
    _p("text_rec_score_thresh", "Recognition score threshold", "float", 0.0, "advanced",
       "Drop recognised lines below this confidence.",
       min=0.0, max=1.0, step=0.05),
    _p("use_doc_orientation_classify", "Document orientation classification", "bool", False, "advanced",
       "Extra model pass that detects rotated pages (0/90/180/270)."),
    _p("use_doc_unwarping", "Document unwarping", "bool", False, "advanced",
       "Extra model pass that flattens curved or photographed pages. Expensive."),
    _p("use_textline_orientation", "Text-line orientation", "bool", False, "advanced",
       "Extra model pass that detects upside-down text lines."),
    _p("max_image_side", "Downscale images above (px)", "int", 0, "advanced",
       "Shrink images or rendered pages whose longest side exceeds this. 0 disables.",
       min=0, max=10000),
    _p("max_pages", "Max pages per PDF", "int", 0, "advanced",
       "Only OCR the first N pages of each PDF. 0 means all pages.",
       min=0, max=1000),
]

TESTING_PARAMS: list[dict[str, Any]] = [
    _p("run_label", "Run label", "text", "", "general",
       "Free-text name for this run, e.g. 'AWS c7i.2xlarge, small models'."),
    _p("warmup_runs", "Warm-up inferences per worker", "int", 1, "general",
       "Inferences each worker runs on a built-in image before timing starts. Keeps first-call overhead out of file timings.",
       min=0, max=20),
    _p("iterations", "Iterations", "int", 1, "general",
       "Process the whole dataset this many times. Two or more enables the output stability check.",
       min=1, max=20),
    _p("sweep_workers", "Worker sweep", "text", "", "general",
       "Comma-separated worker counts, e.g. '1,2,4,8'. Runs one trial per value and overrides 'Parallel workers'. Leave empty for a single trial."),
    _p("max_files", "Limit to first N files", "int", 0, "general",
       "Benchmark only part of the dataset. 0 means all files.",
       min=0, max=2000),
    _p("low_conf_threshold", "Low-confidence threshold", "float", 0.8, "advanced",
       "Lines with confidence below this are counted as low-confidence.",
       min=0.0, max=1.0, step=0.05),
    _p("acc_case_insensitive", "Accuracy: ignore case", "bool", True, "advanced",
       "Compare OCR text with ground truth without regard to letter case."),
    _p("acc_ignore_punctuation", "Accuracy: ignore punctuation", "bool", False, "advanced",
       "Remove punctuation from both texts before comparing."),
    _p("acc_ignore_whitespace", "Accuracy: ignore all whitespace for CER", "bool", False, "advanced",
       "Compute character error rate with all whitespace removed, so line breaks and spacing differences do not count."),
    _p("shuffle_files", "Shuffle file order", "bool", False, "advanced",
       "Randomise the order files are dispatched to workers."),
    _p("shuffle_seed", "Shuffle seed", "int", 42, "advanced",
       "Seed for the shuffle, so a shuffled order is repeatable.",
       min=0, max=2_147_483_647),
    _p("file_timeout_s", "Per-file timeout (s)", "int", 300, "advanced",
       "A worker that takes longer than this on one file is restarted and the file is marked failed.",
       min=10, max=3600),
    _p("sample_interval_ms", "System sampling interval (ms)", "int", 500, "advanced",
       "How often CPU and memory are sampled during a run.",
       min=100, max=5000),
    _p("store_text", "Store recognised text", "bool", True, "advanced",
       "Keep OCR text per file for viewing and diffing. Turn off to keep result files small."),
]

PANELS = {"config": CONFIG_PARAMS, "testing": TESTING_PARAMS}
ALL_PARAMS = {p["key"]: p for p in CONFIG_PARAMS + TESTING_PARAMS}


def defaults(panel: str) -> dict[str, Any]:
    return {p["key"]: p["default"] for p in PANELS[panel]}


def validate(panel: str, values: dict[str, Any]) -> dict[str, Any]:
    """Merge values onto defaults, coerce types and clamp ranges."""
    out = defaults(panel)
    errors = []
    for p in PANELS[panel]:
        k = p["key"]
        if k not in values or values[k] is None:
            continue
        v = values[k]
        try:
            if p["type"] == "int":
                v = int(v)
            elif p["type"] == "float":
                v = float(v)
            elif p["type"] == "bool":
                v = v if isinstance(v, bool) else str(v).lower() in ("1", "true", "yes", "on")
            elif p["type"] in ("text", "select"):
                v = str(v)
        except (TypeError, ValueError):
            errors.append(f"{p['label']}: invalid value {values[k]!r}")
            continue
        if p["type"] in ("int", "float"):
            if "min" in p and v < p["min"]:
                errors.append(f"{p['label']}: must be at least {p['min']}")
                continue
            if "max" in p and v > p["max"]:
                errors.append(f"{p['label']}: must be at most {p['max']}")
                continue
        if p["type"] == "select" and v not in p["options"]:
            errors.append(f"{p['label']}: unknown option {v!r}")
            continue
        out[k] = v
    if errors:
        raise ValueError("; ".join(errors))
    return out


def parse_sweep(text: str) -> list[int]:
    text = (text or "").strip()
    if not text:
        return []
    vals = []
    for part in text.replace(" ", "").split(","):
        if not part:
            continue
        n = int(part)
        if n < 1 or n > 64:
            raise ValueError(f"Worker sweep value {n} out of range 1-64")
        vals.append(n)
    return vals
