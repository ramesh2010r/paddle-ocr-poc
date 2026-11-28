"""Datasets: a named folder of invoice files plus optional ground-truth .txt files.

Layout:
    datasets/<id>/meta.json
    datasets/<id>/files/<name>.pdf|jpg|png
    datasets/<id>/gt/<stem>.txt         ground truth, matched to a file by stem
"""

from __future__ import annotations

import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from . import document
from .storage import DATASETS_DIR, IMPORT_DIR, read_json, safe_child, write_json

MAX_FILES = int(os.environ.get("MAX_FILES_PER_DATASET", "2000"))
MAX_FILE_BYTES = int(float(os.environ.get("MAX_FILE_MB", "50")) * 1024 * 1024)

_lock = threading.RLock()
_SAFE = re.compile(r"[^A-Za-z0-9._ ()-]+")


def _clean_name(name: str) -> str:
    base = os.path.basename(name.replace("\\", "/")).strip()
    base = _SAFE.sub("_", base).strip(" .")
    if not base:
        raise ValueError("empty file name")
    return base[:200]


def _dir(ds_id: str) -> Path:
    return safe_child(DATASETS_DIR, ds_id)


def _meta_path(ds_id: str) -> Path:
    return _dir(ds_id) / "meta.json"


def _load(ds_id: str) -> dict:
    meta = read_json(_meta_path(ds_id))
    if meta is None:
        raise KeyError(ds_id)
    return meta


def _save(meta: dict) -> None:
    write_json(_meta_path(meta["id"]), meta)


def create(name: str) -> dict:
    name = (name or "").strip() or "dataset"
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "dataset"
    ds_id = f"{slug}-{uuid.uuid4().hex[:6]}"
    d = _dir(ds_id)
    (d / "files").mkdir(parents=True)
    (d / "gt").mkdir()
    meta = {"id": ds_id, "name": name, "created": time.time(), "files": {}, "gt": {}}
    _save(meta)
    return meta


def list_all() -> list[dict]:
    out = []
    for p in sorted(DATASETS_DIR.iterdir()) if DATASETS_DIR.exists() else []:
        meta = read_json(p / "meta.json")
        if meta:
            out.append(_brief(meta))
    out.sort(key=lambda m: m["created"], reverse=True)
    return out


def _stem(name: str) -> str:
    return Path(name).stem.lower()


def _brief(meta: dict) -> dict:
    files = meta["files"]
    gt = meta["gt"]
    return {
        "id": meta["id"],
        "name": meta["name"],
        "created": meta["created"],
        "file_count": len(files),
        "page_count": sum(f.get("pages", 1) for f in files.values()),
        "bytes": sum(f["size"] for f in files.values()),
        "types": _type_counts(files),
        "gt_count": sum(1 for n in files if _stem(n) in gt),
    }


def _type_counts(files: dict) -> dict:
    c: dict[str, int] = {}
    for f in files.values():
        c[f["ext"]] = c.get(f["ext"], 0) + 1
    return c


def get(ds_id: str) -> dict:
    meta = _load(ds_id)
    b = _brief(meta)
    b["files"] = [
        {**f, "name": n, "gt": meta["gt"].get(_stem(n))}
        for n, f in sorted(meta["files"].items())
    ]
    b["orphan_gt"] = sorted(s for s in meta["gt"] if s not in {_stem(n) for n in meta["files"]})
    return b


def delete(ds_id: str) -> None:
    d = _dir(ds_id)
    if not (d / "meta.json").exists():
        raise KeyError(ds_id)
    shutil.rmtree(d)


def file_path(ds_id: str, name: str) -> Path:
    meta = _load(ds_id)
    if name not in meta["files"]:
        raise KeyError(name)
    return safe_child(_dir(ds_id) / "files", name)


def doc_paths(ds_id: str) -> list[tuple[str, Path]]:
    meta = _load(ds_id)
    base = _dir(ds_id) / "files"
    return [(n, base / n) for n in sorted(meta["files"])]


def ground_truth(ds_id: str) -> dict[str, str]:
    """stem -> text for every ground-truth file."""
    meta = _load(ds_id)
    out = {}
    for stem in meta["gt"]:
        p = _dir(ds_id) / "gt" / f"{stem}.txt"
        try:
            out[stem] = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            pass
    return out


def add_stream(ds_id: str, filename: str, stream) -> dict:
    """Save one uploaded file. Returns {name, status, reason?}."""
    try:
        name = _clean_name(filename)
    except ValueError as e:
        return {"name": filename, "status": "rejected", "reason": str(e)}
    ext = Path(name).suffix.lower()
    if ext not in document.DOC_EXTS | document.GT_EXTS:
        return {"name": name, "status": "rejected", "reason": f"unsupported type {ext or '(none)'}"}

    d = _dir(ds_id)
    tmp = d / f".upload-{uuid.uuid4().hex}"
    size = 0
    head = b""
    try:
        with open(tmp, "wb") as out:
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                if len(head) < 1024:
                    head += chunk[: 1024 - len(head)]
                size += len(chunk)
                if size > MAX_FILE_BYTES:
                    raise ValueError(f"larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
                out.write(chunk)
        if size == 0:
            raise ValueError("empty file")
        if not document.check_magic(ext, head):
            raise ValueError(f"content is not a valid {ext[1:].upper()}")
        return _commit(ds_id, name, ext, tmp, size, source="upload")
    except ValueError as e:
        return {"name": name, "status": "rejected", "reason": str(e)}
    finally:
        if tmp.exists():
            tmp.unlink()


def _commit(ds_id: str, name: str, ext: str, tmp: Path, size: int, source: str) -> dict:
    d = _dir(ds_id)
    if ext in document.GT_EXTS:
        stem = _stem(name)
        with _lock:
            meta = _load(ds_id)
            os.replace(tmp, d / "gt" / f"{stem}.txt")
            meta["gt"][stem] = {"source": source, "updated": time.time()}
            _save(meta)
        return {"name": name, "status": "ground_truth"}

    pages = 1
    if ext == ".pdf":
        try:
            pages = document.pdf_page_count(tmp)
        except Exception as e:  # noqa: BLE001 - any parse failure means unusable
            raise ValueError(f"cannot open PDF: {e}") from e
    with _lock:
        meta = _load(ds_id)
        if name in meta["files"]:
            return {"name": name, "status": "skipped", "reason": "already in dataset"}
        if len(meta["files"]) >= MAX_FILES:
            return {"name": name, "status": "rejected", "reason": f"dataset limit of {MAX_FILES} files reached"}
        os.replace(tmp, d / "files" / name)
        meta["files"][name] = {"ext": ext.lstrip(".").replace("jpeg", "jpg"), "size": size, "pages": pages,
                               "added": time.time()}
        _save(meta)
    return {"name": name, "status": "added", "pages": pages}


def remove_file(ds_id: str, name: str) -> None:
    with _lock:
        meta = _load(ds_id)
        if name not in meta["files"]:
            raise KeyError(name)
        safe_child(_dir(ds_id) / "files", name).unlink(missing_ok=True)
        del meta["files"][name]
        _save(meta)


def get_gt(ds_id: str, stem: str) -> str:
    meta = _load(ds_id)
    stem = stem.lower()
    if stem not in meta["gt"]:
        raise KeyError(stem)
    return (_dir(ds_id) / "gt" / f"{stem}.txt").read_text(encoding="utf-8", errors="replace")


def put_gt(ds_id: str, stem: str, text: str, source: str = "edited") -> None:
    stem = _stem(_clean_name(stem + ".txt"))
    with _lock:
        meta = _load(ds_id)
        p = safe_child(_dir(ds_id) / "gt", f"{stem}.txt")
        p.write_text(text, encoding="utf-8")
        meta["gt"][stem] = {"source": source, "updated": time.time()}
        _save(meta)


def delete_gt(ds_id: str, stem: str) -> None:
    with _lock:
        meta = _load(ds_id)
        stem = stem.lower()
        if stem not in meta["gt"]:
            raise KeyError(stem)
        safe_child(_dir(ds_id) / "gt", f"{stem}.txt").unlink(missing_ok=True)
        del meta["gt"][stem]
        _save(meta)


def gt_from_text_layer(ds_id: str, overwrite: bool = False) -> dict:
    """Create ground truth from the embedded text of digital PDFs."""
    meta = _load(ds_id)
    created, skipped, no_text = [], [], []
    for name, f in sorted(meta["files"].items()):
        if f["ext"] != "pdf":
            continue
        stem = _stem(name)
        if stem in meta["gt"] and not overwrite:
            skipped.append(name)
            continue
        text = document.pdf_text_layer(_dir(ds_id) / "files" / name)
        if len("".join(text.split())) < 20:
            no_text.append(name)
            continue
        put_gt(ds_id, stem, text + "\n", source="pdf-text-layer")
        created.append(name)
    return {"created": created, "skipped_existing": skipped, "no_text_layer": no_text}


def import_folders() -> list[dict]:
    out = []
    for p in sorted(IMPORT_DIR.iterdir()):
        if p.is_dir():
            n = sum(1 for f in p.rglob("*") if f.is_file() and f.suffix.lower() in document.DOC_EXTS)
            g = sum(1 for f in p.rglob("*") if f.is_file() and f.suffix.lower() in document.GT_EXTS)
            out.append({"folder": p.name, "documents": n, "ground_truth": g})
    loose = sum(1 for f in IMPORT_DIR.iterdir() if f.is_file() and f.suffix.lower() in document.DOC_EXTS)
    if loose:
        out.insert(0, {"folder": ".", "documents": loose,
                       "ground_truth": sum(1 for f in IMPORT_DIR.iterdir() if f.suffix.lower() in document.GT_EXTS)})
    return out


def import_folder(ds_id: str, folder: str) -> dict:
    src = IMPORT_DIR if folder in ("", ".") else safe_child(IMPORT_DIR, folder)
    if not src.is_dir():
        raise KeyError(folder)
    files = sorted(f for f in (src.rglob("*") if src != IMPORT_DIR else src.iterdir()) if f.is_file())
    results = []
    for f in files:
        with open(f, "rb") as fh:
            results.append(add_stream(ds_id, f.name, fh))
    return _tally(results)


def _tally(results: list[dict]) -> dict:
    t: dict = {"added": 0, "ground_truth": 0, "skipped": 0, "rejected": 0, "details": []}
    for r in results:
        t[r["status"]] = t.get(r["status"], 0) + 1
        if r["status"] in ("skipped", "rejected"):
            t["details"].append(r)
    return t


tally = _tally
