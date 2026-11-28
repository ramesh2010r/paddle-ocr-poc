"""Filesystem layout under DATA_DIR (a Docker volume)."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", "/data")).resolve()
DATASETS_DIR = DATA_DIR / "datasets"
RUNS_DIR = DATA_DIR / "runs"
IMPORT_DIR = DATA_DIR / "import"
LAYOUT_FILE = DATA_DIR / "layout.json"

for d in (DATASETS_DIR, RUNS_DIR, IMPORT_DIR):
    d.mkdir(parents=True, exist_ok=True)


def write_json(path: Path, obj) -> None:
    """Atomic JSON write so a crash never leaves a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_json(path: Path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def safe_child(base: Path, name: str) -> Path:
    """Resolve name under base and refuse anything that escapes it."""
    p = (base / name).resolve()
    if p != base and base not in p.parents:
        raise ValueError("invalid path")
    return p
