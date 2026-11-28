"""Benchmark run orchestration.

A run is one or more trials (one per worker count in the sweep). Each trial:
  1. starts a fresh pool of worker processes and waits until every worker has
     loaded the models and finished its warm-up (cold-start time, reported
     separately and not included in throughput);
  2. processes the dataset `iterations` times, one iteration after another;
  3. shuts the pool down.

The parent dispatches one file at a time to each idle worker through that
worker's own inbox, so it always knows which file each worker holds. That
makes per-file timeouts and crash handling exact.

Only one run executes at a time so runs never compete for CPU.
"""

from __future__ import annotations

import multiprocessing as mp
import queue
import random
import threading
import time
import traceback
import uuid
from collections import deque
from pathlib import Path

from . import accuracy, datasets, params, stats, sysinfo
from .storage import RUNS_DIR, read_json, safe_child, write_json
from .worker import worker_main

_ctx = mp.get_context("spawn")
STARTUP_TIMEOUT_S = 1800  # first start may download models


class Cancelled(Exception):
    pass


class Pool:
    def __init__(self, cfg: dict, testing: dict, n: int):
        self.cfg = cfg
        self.testing = testing
        self.result_q = _ctx.Queue()
        self.workers: dict[int, dict] = {}
        self._next_id = 0
        for _ in range(n):
            self.spawn()

    def spawn(self, replacement: bool = False) -> int:
        wid = self._next_id
        self._next_id += 1
        inbox = _ctx.Queue()
        p = _ctx.Process(target=worker_main, args=(wid, self.cfg, self.testing, inbox, self.result_q),
                         daemon=True, name=f"ocr-worker-{wid}")
        p.start()
        self.workers[wid] = {"proc": p, "inbox": inbox, "ready": False, "task": None, "since": None,
                             "pid": p.pid, "replacement": replacement}
        return wid

    def pids(self) -> list[int]:
        return [w["pid"] for w in self.workers.values() if w["proc"].is_alive()]

    def assign(self, wid: int, task) -> None:
        w = self.workers[wid]
        w["task"] = task[0]
        w["since"] = time.time()
        w["inbox"].put(task)

    def kill(self, wid: int) -> None:
        w = self.workers.pop(wid, None)
        if not w:
            return
        if w["proc"].is_alive():
            w["proc"].terminate()
            w["proc"].join(5)
            if w["proc"].is_alive():
                w["proc"].kill()

    def stop(self, graceful: bool = True) -> None:
        if graceful:
            for w in self.workers.values():
                try:
                    w["inbox"].put(None)
                except Exception:
                    pass
            deadline = time.time() + 10
            for w in self.workers.values():
                w["proc"].join(max(0.1, deadline - time.time()))
        for wid in list(self.workers):
            self.kill(wid)
        self.result_q.close()


class Run:
    def __init__(self, ds: dict, cfg: dict, testing: dict, sweep: list[int]):
        self.id = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:4]
        self.dataset_id = ds["id"]
        self.dataset_name = ds["name"]
        self.created = time.time()
        self.config = cfg
        self.testing = testing
        self.fingerprint = sysinfo.fingerprint()
        self.effective_cores = sysinfo.effective_cores()
        self.status = "queued"
        self.phase = "Queued"
        self.error: str | None = None
        self.finished: float | None = None
        self.trials = [
            {"index": i, "workers": n, "cpu_threads": cfg["cpu_threads"], "status": "pending",
             "startup": {"model_prepare_ms": None, "pool_ready_ms": None, "workers": []},
             "iterations": [], "restarts": 0}
            for i, n in enumerate(sweep or [cfg["workers"]])
        ]
        self.records: list[dict] = []
        self.samples: list[dict] = []
        self.files_planned = 0
        self.cancel_evt = threading.Event()
        self.lock = threading.Lock()
        self._summary_cache: tuple | None = None

    # ---- serialisation -------------------------------------------------
    def summaries(self) -> list[dict]:
        key = (len(self.records), self.status, tuple(t["status"] for t in self.trials),
               tuple(len(t["iterations"]) for t in self.trials), len(self.samples) // 20)
        if self._summary_cache and self._summary_cache[0] == key:
            return self._summary_cache[1]
        out = []
        for t in self.trials:
            recs = [r for r in self.records if r["trial"] == t["index"]]
            samp = [s for s in self.samples if s["trial"] == t["index"] and s.get("phase") == "processing"]
            out.append(stats.summarize_trial(t, recs, samp, self.effective_cores))
        self._summary_cache = (key, out)
        return out

    def brief(self) -> dict:
        s = self.summaries()
        best = max((x for x in s if x.get("files_per_min")), key=lambda x: x["files_per_min"], default=None)
        acc = next((x["accuracy"] for x in s if x.get("accuracy")), None)
        return {
            "id": self.id,
            "label": self.testing.get("run_label", ""),
            "dataset_id": self.dataset_id,
            "dataset_name": self.dataset_name,
            "created": self.created,
            "finished": self.finished,
            "status": self.status,
            "det_model": self.config["det_model"],
            "rec_model": self.config["rec_model"],
            "workers": [t["workers"] for t in self.trials],
            "cpu_threads": self.config["cpu_threads"],
            "files_planned": self.files_planned,
            "iterations": self.testing["iterations"],
            "best_files_per_min": best["files_per_min"] if best else None,
            "best_workers": best["workers"] if best else None,
            "cer_micro": acc["cer_micro"] if acc else None,
            "arch": self.fingerprint.get("arch"),
            "cpu_model": self.fingerprint.get("cpu_model"),
            "effective_cores": self.effective_cores,
            "host_label": self.fingerprint.get("host_label"),
        }

    def full(self) -> dict:
        return {
            **self.brief(),
            "phase": self.phase,
            "error": self.error,
            "config": self.config,
            "testing": self.testing,
            "fingerprint": self.fingerprint,
            "trials": self.trials,
            "summaries": self.summaries(),
            "records": self.records,
            "samples": self.samples,
        }

    def persist(self) -> None:
        with self.lock:
            data = self.full()
        write_json(RUNS_DIR / f"{self.id}.json", data)
        write_json(RUNS_DIR / f"{self.id}.brief.json", self.brief())


class StoredRun:
    """A finished run loaded from disk, with the same read interface as Run."""

    def __init__(self, data: dict):
        self.data = data
        self.id = data["id"]
        self.records = data["records"]
        self.status = data["status"]

    def full(self):
        return self.data

    def brief(self):
        return {k: self.data.get(k) for k in (
            "id", "label", "dataset_id", "dataset_name", "created", "finished", "status", "det_model",
            "rec_model", "workers", "cpu_threads", "files_planned", "iterations", "best_files_per_min",
            "best_workers", "cer_micro", "arch", "cpu_model", "effective_cores", "host_label")}


def strip_record(r: dict) -> dict:
    out = {k: v for k, v in r.items() if k != "pages"}
    out["pages"] = [{k: v for k, v in p.items() if k != "text"} for p in r.get("pages", [])]
    out["has_text"] = any("text" in p for p in r.get("pages", []))
    return out


class RunManager:
    def __init__(self):
        self.lock = threading.Lock()
        self.active: Run | None = None
        self._cache: dict[str, StoredRun] = {}
        self._mark_interrupted()

    def _mark_interrupted(self):
        for p in RUNS_DIR.glob("*.brief.json"):
            b = read_json(p)
            if b and b.get("status") in ("queued", "preparing", "running"):
                full_p = RUNS_DIR / p.name.replace(".brief.json", ".json")
                full = read_json(full_p)
                for obj, path in ((b, p), (full, full_p)):
                    if obj:
                        obj["status"] = "interrupted"
                        write_json(path, obj)

    # ---- queries ------------------------------------------------------
    def list(self) -> list[dict]:
        out = []
        for p in RUNS_DIR.glob("*.brief.json"):
            b = read_json(p)
            if b:
                out.append(b)
        if self.active and not any(b["id"] == self.active.id for b in out):
            out.append(self.active.brief())
        elif self.active:
            out = [self.active.brief() if b["id"] == self.active.id else b for b in out]
        out.sort(key=lambda b: b["created"], reverse=True)
        return out

    def get(self, run_id: str):
        if self.active and self.active.id == run_id:
            return self.active
        if run_id in self._cache:
            return self._cache[run_id]
        data = read_json(safe_child(RUNS_DIR, f"{run_id}.json"))
        if data is None:
            raise KeyError(run_id)
        sr = StoredRun(data)
        if len(self._cache) > 4:
            self._cache.pop(next(iter(self._cache)))
        self._cache[run_id] = sr
        return sr

    def delete(self, run_id: str) -> None:
        if self.active and self.active.id == run_id:
            raise RuntimeError("cannot delete a run that is in progress")
        found = False
        for suffix in (".json", ".brief.json"):
            p = safe_child(RUNS_DIR, f"{run_id}{suffix}")
            if p.exists():
                p.unlink()
                found = True
        self._cache.pop(run_id, None)
        if not found:
            raise KeyError(run_id)

    # ---- control ------------------------------------------------------
    def start(self, dataset_id: str, config: dict, testing: dict) -> Run:
        cfg = params.validate("config", config)
        tst = params.validate("testing", testing)
        sweep = params.parse_sweep(tst["sweep_workers"])
        ds = datasets.get(dataset_id)
        if not ds["file_count"]:
            raise ValueError("dataset has no files")
        with self.lock:
            if self.active and self.active.status in ("queued", "preparing", "running"):
                raise RuntimeError("another run is in progress")
            run = Run(ds, cfg, tst, sweep)
            self.active = run
        threading.Thread(target=self._execute, args=(run,), daemon=True, name=f"run-{run.id}").start()
        return run

    def cancel(self, run_id: str) -> None:
        if not (self.active and self.active.id == run_id):
            raise KeyError(run_id)
        self.active.cancel_evt.set()
        self.active.phase = "Cancelling…"

    # ---- execution ----------------------------------------------------
    def _execute(self, run: Run) -> None:
        sampler_stop = threading.Event()
        state = {"pool": None, "trial": 0, "phase": "startup"}
        t_run0 = time.monotonic()

        def sample_loop():
            s = sysinfo.Sampler()
            interval = run.testing["sample_interval_ms"] / 1000
            while not sampler_stop.wait(interval):
                pool = state["pool"]
                s.set_pids(pool.pids() if pool else [])
                snap = s.sample()
                snap.update({"t": round(time.monotonic() - t_run0, 2), "trial": state["trial"],
                             "phase": state["phase"]})
                with run.lock:
                    run.samples.append(snap)

        threading.Thread(target=sample_loop, daemon=True).start()
        try:
            files = datasets.doc_paths(run.dataset_id)
            meta = datasets.get(run.dataset_id)
            sizes = {f["name"]: f for f in meta["files"]}
            if run.testing["shuffle_files"]:
                random.Random(run.testing["shuffle_seed"]).shuffle(files)
            if run.testing["max_files"]:
                files = files[: run.testing["max_files"]]
            run.files_planned = len(files)
            gt = datasets.ground_truth(run.dataset_id)

            run.status = "preparing"
            run.phase = "Preparing models (downloads on first use)"
            prep_ms = self._prepare_models(run)

            run.status = "running"
            for trial in run.trials:
                state["trial"] = trial["index"]
                state["phase"] = "startup"
                trial["startup"]["model_prepare_ms"] = prep_ms if trial["index"] == 0 else None
                self._run_trial(run, trial, files, sizes, gt, state)
                run.persist()
            run.status = "completed"
            run.phase = "Completed"
        except Cancelled:
            run.status = "cancelled"
            run.phase = "Cancelled"
            for t in run.trials:
                if t["status"] in ("pending", "starting", "running"):
                    t["status"] = "cancelled"
        except Exception as e:
            run.status = "failed"
            run.error = f"{type(e).__name__}: {e}"
            run.phase = "Failed"
            run.error_trace = traceback.format_exc()
            for t in run.trials:
                if t["status"] in ("pending", "starting", "running"):
                    t["status"] = "failed"
        finally:
            sampler_stop.set()
            pool = state.get("pool")
            if pool:
                pool.stop(graceful=False)
            run.finished = time.time()
            run.persist()

    def _prepare_models(self, run: Run) -> float:
        """Build PaddleOCR once in a throwaway process so model downloads are
        not counted as any worker's load time and workers never race to
        download the same files."""
        q = _ctx.Queue()
        t0 = time.monotonic()
        p = _ctx.Process(target=worker_main, args=(-1, run.config, run.testing, None, q, "prepare"), daemon=True)
        p.start()
        try:
            while True:
                if run.cancel_evt.is_set():
                    raise Cancelled()
                try:
                    msg = q.get(timeout=0.5)
                except queue.Empty:
                    if not p.is_alive():
                        raise RuntimeError(f"model preparation process exited with code {p.exitcode}")
                    if time.monotonic() - t0 > STARTUP_TIMEOUT_S:
                        raise RuntimeError("model preparation timed out")
                    continue
                if msg[0] == "fatal":
                    raise RuntimeError("model preparation failed:\n" + msg[2])
                if msg[0] == "ready":
                    return round((time.monotonic() - t0) * 1000, 1)
        finally:
            p.join(10)
            if p.is_alive():
                p.terminate()

    def _run_trial(self, run, trial, files, sizes, gt, state) -> None:
        cfg = {**run.config, "workers": trial["workers"]}
        trial["status"] = "starting"
        run.phase = f"Trial {trial['index'] + 1}/{len(run.trials)}: starting {trial['workers']} worker(s)"
        t0 = time.monotonic()
        pool = Pool(cfg, run.testing, trial["workers"])
        state["pool"] = pool
        startup_workers = []
        try:
            ready = 0
            while ready < trial["workers"]:
                if run.cancel_evt.is_set():
                    raise Cancelled()
                try:
                    msg = pool.result_q.get(timeout=0.5)
                except queue.Empty:
                    dead = [w for w in pool.workers.values() if not w["proc"].is_alive()]
                    if dead:
                        raise RuntimeError(f"worker exited during startup (exit code {dead[0]['proc'].exitcode}); "
                                           "this is often out-of-memory - try fewer workers")
                    if time.monotonic() - t0 > STARTUP_TIMEOUT_S:
                        raise RuntimeError("workers did not start in time")
                    continue
                if msg[0] == "fatal":
                    raise RuntimeError(f"worker {msg[1]} failed to start:\n{msg[2]}")
                if msg[0] == "ready":
                    _, wid, pid, info = msg
                    pool.workers[wid]["ready"] = True
                    startup_workers.append({"worker": wid, "pid": pid, **info})
                    ready += 1
            trial["startup"]["pool_ready_ms"] = round((time.monotonic() - t0) * 1000, 1)
            trial["startup"]["workers"] = startup_workers
            trial["status"] = "running"
            state["phase"] = "processing"

            for it in range(run.testing["iterations"]):
                run.phase = (f"Trial {trial['index'] + 1}/{len(run.trials)} ({trial['workers']} workers), "
                             f"iteration {it + 1}/{run.testing['iterations']}")
                self._run_iteration(run, trial, pool, it, files, sizes, gt, startup_workers)
                run.persist()
            trial["status"] = "completed"
        finally:
            state["phase"] = "shutdown"
            state["pool"] = None
            # Workers are idle after a completed trial; on cancel or error they may be mid-file, so kill them.
            pool.stop(graceful=trial["status"] == "completed")

    def _run_iteration(self, run, trial, pool, it, files, sizes, gt, startup_workers) -> None:
        info = {"index": it, "files": len(files), "done": 0, "failed": 0, "wall_ms": None,
                "started": time.time(), "ended": None}
        trial["iterations"].append(info)
        t0 = time.time()
        pending = deque((i, str(p)) for i, (_, p) in enumerate(files))
        timeout = run.testing["file_timeout_s"]
        done = 0

        def finish(task_id, wid, rec):
            nonlocal done
            name = files[task_id][0]
            f = sizes.get(name, {})
            rec.update({"trial": trial["index"], "iteration": it, "worker": wid, "file": name,
                        "ext": f.get("ext", Path(name).suffix.lstrip(".")), "size": f.get("size")})
            full_text = rec.pop("full_text", None)
            g = gt.get(Path(name).stem.lower())
            if g is not None and full_text is not None and not rec.get("error"):
                rec["acc"] = accuracy.compare(full_text, g, run.testing)
            if not run.testing["store_text"] or it > 0:
                for pg in rec.get("pages", []):
                    pg.pop("text", None)
            with run.lock:
                run.records.append(rec)
            done += 1
            info["done"] = done
            if rec.get("error"):
                info["failed"] += 1

        while done < len(files):
            if run.cancel_evt.is_set():
                raise Cancelled()
            for wid, w in list(pool.workers.items()):
                if w["ready"] and w["task"] is None and pending:
                    task_id, path = pending.popleft()
                    pool.assign(wid, (task_id, path, t0))
            try:
                msg = pool.result_q.get(timeout=0.2)
            except queue.Empty:
                msg = None
            if msg:
                kind = msg[0]
                if kind == "result":
                    _, wid, task_id, rec = msg
                    w = pool.workers.get(wid)
                    if w and w["task"] == task_id:
                        w["task"] = None
                        finish(task_id, wid, rec)
                elif kind == "ready":
                    _, wid, pid, i = msg
                    if wid in pool.workers:
                        pool.workers[wid]["ready"] = True
                        startup_workers.append({"worker": wid, "pid": pid, "replacement": True, **i})
                elif kind == "fatal":
                    _, wid, err = msg
                    pool.kill(wid)
                    raise RuntimeError(f"replacement worker {wid} failed to start:\n{err}")

            now = time.time()
            for wid, w in list(pool.workers.items()):
                reason = None
                if w["task"] is not None and now - w["since"] > timeout:
                    reason = f"timed out after {timeout}s"
                elif not w["proc"].is_alive():
                    code = w["proc"].exitcode
                    reason = f"worker crashed (exit code {code}{', likely out of memory' if code in (-9, 137) else ''})"
                if reason:
                    task_id = w["task"]
                    pool.kill(wid)
                    trial["restarts"] += 1
                    if task_id is not None:
                        finish(task_id, wid, {"error": reason, "pages": [], "page_count": 0,
                                              "total_ms": round((now - w["since"]) * 1000, 2),
                                              "queue_ms": round((w["since"] - t0) * 1000, 2),
                                              "started_at": w["since"]})
                    pool.spawn(replacement=True)

        info["wall_ms"] = round((time.time() - t0) * 1000, 1)
        info["ended"] = time.time()


manager = RunManager()
