"""Aggregate per-file records into run / trial summaries."""

from __future__ import annotations

import math
from collections import defaultdict


def dist(values: list[float]) -> dict | None:
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    n = len(vals)

    def pct(p):
        if n == 1:
            return vals[0]
        k = (n - 1) * p
        lo, hi = math.floor(k), math.ceil(k)
        return vals[lo] + (vals[hi] - vals[lo]) * (k - lo)

    mean = sum(vals) / n
    var = sum((v - mean) ** 2 for v in vals) / n
    return {
        "n": n,
        "min": round(vals[0], 2),
        "mean": round(mean, 2),
        "p50": round(pct(0.5), 2),
        "p90": round(pct(0.9), 2),
        "p95": round(pct(0.95), 2),
        "p99": round(pct(0.99), 2),
        "max": round(vals[-1], 2),
        "std": round(math.sqrt(var), 2),
    }


def _ratio(a, b):
    return a / b if b else None


def summarize_trial(trial: dict, records: list[dict], samples: list[dict], effective_cores: float) -> dict:
    ok = [r for r in records if not r.get("error")]
    failed = [r for r in records if r.get("error")]
    pages = sum(r.get("page_count", 0) for r in ok)

    iters = []
    for it in trial.get("iterations", []):
        wall = it.get("wall_ms")
        it_ok = [r for r in ok if r["iteration"] == it["index"]]
        it_pages = sum(r.get("page_count", 0) for r in it_ok)
        iters.append({
            "index": it["index"],
            "wall_ms": wall,
            "files": it.get("files"),
            "done": it.get("done", 0),
            "failed": it.get("failed", 0),
            "files_per_min": round(len(it_ok) / (wall / 60000), 2) if wall else None,
            "pages_per_s": round(it_pages / (wall / 1000), 3) if wall else None,
        })
    finished = [i for i in iters if i["wall_ms"]]
    total_wall = sum(i["wall_ms"] for i in finished)
    ok_finished = [r for r in ok if any(r["iteration"] == i["index"] for i in finished)]
    pages_finished = sum(r.get("page_count", 0) for r in ok_finished)

    per_page = [r["ocr_ms"] / r["page_count"] for r in ok if r.get("page_count")]

    by_type = defaultdict(list)
    for r in ok:
        by_type[r["ext"]].append(r)
    types = {
        ext: {
            "files": len(rs),
            "pages": sum(x["page_count"] for x in rs),
            "total_ms": dist([x["total_ms"] for x in rs]),
        }
        for ext, rs in by_type.items()
    }

    # Accuracy, micro-averaged (sum of edits / sum of ground-truth length) and per-file mean.
    acc_rs = [r for r in ok if r.get("acc")]
    acc = None
    if acc_rs:
        ce = sum(r["acc"]["char_edits"] for r in acc_rs)
        cc = sum(r["acc"]["gt_chars"] for r in acc_rs)
        we = sum(r["acc"]["word_edits"] for r in acc_rs)
        wc = sum(r["acc"]["gt_words"] for r in acc_rs)
        acc = {
            "files": len(acc_rs),
            "cer_micro": round(_ratio(ce, cc) or 0, 4),
            "wer_micro": round(_ratio(we, wc) or 0, 4),
            "cer": dist([r["acc"]["cer"] for r in acc_rs]),
            "wer": dist([r["acc"]["wer"] for r in acc_rs]),
            "word_f1_mean": round(sum(r["acc"]["word_f1"] for r in acc_rs) / len(acc_rs), 4),
            "word_recall_mean": round(sum(r["acc"]["word_recall"] for r in acc_rs) / len(acc_rs), 4),
            "word_precision_mean": round(sum(r["acc"]["word_precision"] for r in acc_rs) / len(acc_rs), 4),
        }

    # Stability: same file, same trial, different iterations -> identical text?
    stability = None
    hashes = defaultdict(set)
    seen = defaultdict(int)
    for r in ok:
        hashes[r["file"]].add(r.get("text_hash"))
        seen[r["file"]] += 1
    multi = {f for f, n in seen.items() if n > 1}
    if multi:
        stable = sum(1 for f in multi if len(hashes[f]) == 1)
        stability = {"files_compared": len(multi), "stable": stable, "unstable": len(multi) - stable,
                     "unstable_files": sorted(f for f in multi if len(hashes[f]) > 1)[:50]}

    confs = [r["mean_conf"] for r in ok if r.get("mean_conf") is not None]

    cpu = [s["worker_cpu_cores"] for s in samples if s.get("worker_cpu_cores") is not None]
    ccpu = [s["container_cpu_cores"] for s in samples if s.get("container_cpu_cores") is not None]
    rss = [s["worker_rss_bytes"] for s in samples if s.get("worker_rss_bytes")]
    wrss = [s["max_worker_rss_bytes"] for s in samples if s.get("max_worker_rss_bytes")]
    cmem = [s["container_mem_bytes"] for s in samples if s.get("container_mem_bytes")]

    startup = trial.get("startup", {})
    return {
        "workers": trial["workers"],
        "cpu_threads": trial["cpu_threads"],
        "status": trial.get("status"),
        "files_total": len(records),
        "files_ok": len(ok),
        "files_failed": len(failed),
        "pages_ok": pages,
        "wall_ms_total": round(total_wall, 1) if finished else None,
        "files_per_min": round(len(ok_finished) / (total_wall / 60000), 2) if total_wall else None,
        "pages_per_s": round(pages_finished / (total_wall / 1000), 3) if total_wall else None,
        "iterations": iters,
        "total_ms": dist([r["total_ms"] for r in ok]),
        "ocr_ms": dist([r["ocr_ms"] for r in ok]),
        "read_ms": dist([r["read_ms"] for r in ok]),
        "queue_ms": dist([r["queue_ms"] for r in ok]),
        "per_page_ocr_ms": dist(per_page),
        "by_type": types,
        "accuracy": acc,
        "stability": stability,
        "confidence": {
            "mean": round(sum(confs) / len(confs), 4) if confs else None,
            "low_conf_lines": sum(r.get("low_conf", 0) for r in ok),
            "boxes": sum(r.get("boxes", 0) for r in ok),
        },
        "startup": {
            "model_prepare_ms": startup.get("model_prepare_ms"),
            "pool_ready_ms": startup.get("pool_ready_ms"),
            "load_ms": dist([w["load_ms"] for w in startup.get("workers", [])]),
            "first_warmup_ms": dist([w["warmup_ms"][0] for w in startup.get("workers", []) if w.get("warmup_ms")]),
            "workers": startup.get("workers", []),
            "restarts": trial.get("restarts", 0),
        },
        "resources": {
            "worker_cpu_cores_avg": round(sum(cpu) / len(cpu), 2) if cpu else None,
            "worker_cpu_cores_peak": round(max(cpu), 2) if cpu else None,
            "container_cpu_cores_avg": round(sum(ccpu) / len(ccpu), 2) if ccpu else None,
            "cpu_utilization_pct": round(100 * (sum(cpu) / len(cpu)) / effective_cores, 1) if cpu and effective_cores else None,
            "worker_rss_peak_bytes": max(rss) if rss else None,
            "single_worker_rss_peak_bytes": max(wrss) if wrss else None,
            "container_mem_peak_bytes": max(cmem) if cmem else None,
        },
        "oversubscribed": trial["workers"] * trial["cpu_threads"] > effective_cores + 1e-9,
    }
