"""HTTP API and static frontend."""

from __future__ import annotations

import copy
import csv
import hmac
import io
import json
import os
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel

from . import datasets, document, layout, params, sysinfo
from .runner import manager, strip_record

ACCESS_TOKEN = os.environ.get("ACCESS_TOKEN", "").strip()
STATIC_DIR = Path(os.environ.get("STATIC_DIR", Path(__file__).resolve().parent.parent / "static"))

app = FastAPI(title="PaddleOCR Benchmark", docs_url="/api/docs", openapi_url="/api/openapi.json")


# ---------------------------------------------------------------- auth
@app.middleware("http")
async def auth(request: Request, call_next):
    path = request.url.path
    if ACCESS_TOKEN and path.startswith("/api/") and path not in ("/api/health", "/api/login", "/api/auth"):
        supplied = request.cookies.get("ocrbench_token", "")
        h = request.headers.get("authorization", "")
        if h.lower().startswith("bearer "):
            supplied = h[7:].strip()
        if not hmac.compare_digest(supplied, ACCESS_TOKEN):
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
    return await call_next(request)


class Login(BaseModel):
    token: str


@app.get("/api/auth")
def auth_status(request: Request):
    if not ACCESS_TOKEN:
        return {"required": False, "ok": True}
    return {"required": True, "ok": hmac.compare_digest(request.cookies.get("ocrbench_token", ""), ACCESS_TOKEN)}


@app.post("/api/login")
def login(body: Login):
    if not ACCESS_TOKEN or not hmac.compare_digest(body.token.strip(), ACCESS_TOKEN):
        raise HTTPException(401, "invalid token")
    r = JSONResponse({"ok": True})
    r.set_cookie("ocrbench_token", ACCESS_TOKEN, httponly=True, samesite="strict", max_age=30 * 86400)
    return r


def _nf(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except KeyError as e:
        raise HTTPException(404, f"not found: {e}") from e
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


# ---------------------------------------------------------------- system / params
@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/system")
def system():
    return {
        "fingerprint": sysinfo.fingerprint(),
        "limits": {"max_files_per_dataset": datasets.MAX_FILES, "max_file_mb": datasets.MAX_FILE_BYTES // (1024 * 1024)},
        "auth_required": bool(ACCESS_TOKEN),
    }


@app.get("/api/params")
def get_params():
    return {"config": params.CONFIG_PARAMS, "testing": params.TESTING_PARAMS}


@app.get("/api/layout")
def get_layout():
    return layout.get_layout()


class LayoutMove(BaseModel):
    key: str
    group: str


@app.put("/api/layout")
def move_param(body: LayoutMove):
    return _nf(layout.set_group, body.key, body.group)


class LayoutReset(BaseModel):
    panel: str | None = None


@app.post("/api/layout/reset")
def reset_layout(body: LayoutReset):
    if body.panel not in (None, "config", "testing"):
        raise HTTPException(400, "panel must be config or testing")
    return layout.reset(body.panel)


# ---------------------------------------------------------------- datasets
class NewDataset(BaseModel):
    name: str


@app.get("/api/datasets")
def list_datasets():
    return datasets.list_all()


@app.post("/api/datasets")
def create_dataset(body: NewDataset):
    return datasets.create(body.name)


@app.get("/api/datasets/{ds_id}")
def get_dataset(ds_id: str):
    return _nf(datasets.get, ds_id)


@app.delete("/api/datasets/{ds_id}")
def delete_dataset(ds_id: str):
    _nf(datasets.delete, ds_id)
    return {"ok": True}


@app.post("/api/datasets/{ds_id}/files")
def upload_files(ds_id: str, files: list[UploadFile] = File(...)):
    _nf(datasets.get, ds_id)
    results = [datasets.add_stream(ds_id, f.filename or "", f.file) for f in files]
    return datasets.tally(results)


@app.post("/api/datasets/{ds_id}/gt-upload")
def upload_ground_truth(ds_id: str, files: list[UploadFile] = File(...)):
    _nf(datasets.get, ds_id)
    results = [datasets.add_gt_stream(ds_id, f.filename or "", f.file) for f in files]
    return datasets.tally(results)


@app.delete("/api/datasets/{ds_id}/files/{name}")
def delete_file(ds_id: str, name: str):
    _nf(datasets.remove_file, ds_id, name)
    return {"ok": True}


@app.get("/api/datasets/{ds_id}/files/{name}/pages/{page}.png")
def page_png(ds_id: str, name: str, page: int, dpi: int = 110):
    path = _nf(datasets.file_path, ds_id, name)
    try:
        png = document.render_preview_png(path, page, dpi=max(50, min(dpi, 200)))
    except IndexError as e:
        raise HTTPException(404, str(e)) from e
    return Response(png, media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})


@app.get("/api/datasets/{ds_id}/files/{name}/raw")
def raw_file(ds_id: str, name: str):
    return FileResponse(_nf(datasets.file_path, ds_id, name))


class GtBody(BaseModel):
    text: str


@app.get("/api/datasets/{ds_id}/gt/{stem}")
def get_gt(ds_id: str, stem: str):
    return {"stem": stem, "text": _nf(datasets.get_gt, ds_id, stem)}


@app.put("/api/datasets/{ds_id}/gt/{stem}")
def put_gt(ds_id: str, stem: str, body: GtBody):
    _nf(datasets.put_gt, ds_id, stem, body.text)
    return {"ok": True}


@app.delete("/api/datasets/{ds_id}/gt/{stem}")
def delete_gt(ds_id: str, stem: str):
    _nf(datasets.delete_gt, ds_id, stem)
    return {"ok": True}


class GtFromLayer(BaseModel):
    overwrite: bool = False


@app.post("/api/datasets/{ds_id}/gt-from-text-layer")
def gt_from_layer(ds_id: str, body: GtFromLayer):
    return _nf(datasets.gt_from_text_layer, ds_id, body.overwrite)


@app.get("/api/import-folders")
def import_folders():
    return datasets.import_folders()


class ImportBody(BaseModel):
    folder: str


@app.post("/api/datasets/{ds_id}/import")
def import_folder(ds_id: str, body: ImportBody):
    return _nf(datasets.import_folder, ds_id, body.folder)


# ---------------------------------------------------------------- runs
class NewRun(BaseModel):
    dataset_id: str
    config: dict
    testing: dict


@app.get("/api/runs")
def list_runs():
    return manager.list()


@app.post("/api/runs")
def start_run(body: NewRun):
    try:
        run = manager.start(body.dataset_id, body.config, body.testing)
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    except KeyError as e:
        raise HTTPException(404, f"not found: {e}") from e
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"id": run.id}


@app.get("/api/runs/{run_id}")
def get_run(run_id: str, since: int = 0):
    """Run state plus records from index `since`, without OCR text (poll-friendly)."""
    run = _nf(manager.get, run_id)
    lock = getattr(run, "lock", None)
    if lock:
        with lock:
            # Deep-copy the mutable parts so serialisation never races the runner thread.
            data = copy.deepcopy({k: v for k, v in run.full().items() if k not in ("records", "samples")})
            records = copy.deepcopy(run.records[since:])
            samples = list(run.samples)
    else:
        data = run.full()
        records = run.records[since:]
        samples = data["samples"]
    out = {k: v for k, v in data.items() if k not in ("records", "samples")}
    out["records_total"] = len(run.records)
    out["records_since"] = since
    out["records"] = [strip_record(r) for r in records]
    out["samples"] = samples
    return out


@app.get("/api/runs/{run_id}/records/{index}")
def get_record(run_id: str, index: int):
    run = _nf(manager.get, run_id)
    if index < 0 or index >= len(run.records):
        raise HTTPException(404, "record not found")
    rec = run.records[index]
    gt = None
    gt_meta = None
    try:
        ds_id = run.full()["dataset_id"]
        stem = Path(rec["file"]).stem
        gt = datasets.get_gt(ds_id, stem)
        gt_meta = datasets.get_gt_meta(ds_id, stem)
    except (KeyError, FileNotFoundError):
        pass
    # Text is only kept for the first iteration; fall back to that record for the same file and trial.
    text_rec = rec
    if not any("text" in p for p in rec.get("pages", [])):
        text_rec = next((r for r in run.records if r["file"] == rec["file"] and r["trial"] == rec["trial"]
                         and any("text" in p for p in r.get("pages", []))), rec)
    return {"record": rec, "text_pages": [p.get("text") for p in text_rec.get("pages", [])],
            "text_from_iteration": text_rec.get("iteration"), "ground_truth": gt,
            "ground_truth_meta": gt_meta, "dataset_id": run.full()["dataset_id"]}


@app.post("/api/runs/{run_id}/cancel")
def cancel_run(run_id: str):
    _nf(manager.cancel, run_id)
    return {"ok": True}


@app.delete("/api/runs/{run_id}")
def delete_run(run_id: str):
    try:
        manager.delete(run_id)
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    except KeyError as e:
        raise HTTPException(404, "not found") from e
    return {"ok": True}


CSV_COLS = ["trial", "workers", "iteration", "file", "ext", "size", "page_count", "worker", "queue_ms", "read_ms",
            "ocr_ms", "total_ms", "per_page_ms", "boxes", "chars", "mean_conf", "min_conf", "low_conf", "text_hash",
            "cer", "wer", "word_precision", "word_recall", "word_f1", "gt_chars", "error"]


@app.get("/api/runs/{run_id}/export.csv")
def export_csv(run_id: str):
    run = _nf(manager.get, run_id)
    data = run.full()
    workers_by_trial = {t["index"]: t["workers"] for t in data["trials"]}

    def gen():
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(CSV_COLS)
        for r in list(run.records):
            a = r.get("acc") or {}
            pc = r.get("page_count") or 0
            w.writerow([
                r["trial"], workers_by_trial.get(r["trial"]), r["iteration"], r["file"], r.get("ext"), r.get("size"),
                pc, r.get("worker"), r.get("queue_ms"), r.get("read_ms"), r.get("ocr_ms"), r.get("total_ms"),
                round(r["ocr_ms"] / pc, 2) if pc and r.get("ocr_ms") is not None else "",
                r.get("boxes"), r.get("chars"), r.get("mean_conf"), r.get("min_conf"), r.get("low_conf"),
                r.get("text_hash"), a.get("cer"), a.get("wer"), a.get("word_precision"), a.get("word_recall"),
                a.get("word_f1"), a.get("gt_chars"), r.get("error") or "",
            ])
            if buf.tell() > 64 * 1024:
                yield buf.getvalue()
                buf.seek(0)
                buf.truncate()
        yield buf.getvalue()

    return StreamingResponse(gen(), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="run-{run_id}.csv"'})


@app.get("/api/runs/{run_id}/export.json")
def export_json(run_id: str):
    run = _nf(manager.get, run_id)
    lock = getattr(run, "lock", None)
    if lock:
        with lock:
            body = json.dumps(run.full(), ensure_ascii=False)
    else:
        body = json.dumps(run.full(), ensure_ascii=False)
    return Response(body, media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="run-{run_id}.json"'})


# ---------------------------------------------------------------- frontend
@app.get("/{full_path:path}", include_in_schema=False)
def spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(404)
    if STATIC_DIR.exists():
        candidate = (STATIC_DIR / full_path).resolve()
        if full_path and candidate.is_file() and STATIC_DIR.resolve() in candidate.parents:
            return FileResponse(candidate)
        index = STATIC_DIR / "index.html"
        if index.exists():
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"detail": "frontend not built"}, status_code=404)
