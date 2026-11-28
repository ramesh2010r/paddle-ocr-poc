"""Machine fingerprint and resource sampling.

Inside Docker the numbers that matter are what the container is allowed to
use (cgroup limits), not the host totals, so both are reported.
"""

from __future__ import annotations

import os
import platform
import time
from functools import lru_cache
from pathlib import Path

import psutil

CG = Path("/sys/fs/cgroup")


def _read(path: Path) -> str | None:
    try:
        return path.read_text().strip()
    except OSError:
        return None


def cgroup_cpu_limit() -> float | None:
    """CPU cores allowed by cgroup quota, or None when unlimited."""
    v2 = _read(CG / "cpu.max")
    if v2:
        quota, _, period = v2.partition(" ")
        if quota != "max" and period:
            return int(quota) / int(period)
        return None
    q = _read(CG / "cpu" / "cpu.cfs_quota_us") or _read(CG / "cpu,cpuacct" / "cpu.cfs_quota_us")
    p = _read(CG / "cpu" / "cpu.cfs_period_us") or _read(CG / "cpu,cpuacct" / "cpu.cfs_period_us")
    if q and p and int(q) > 0:
        return int(q) / int(p)
    return None


def cgroup_mem_limit() -> int | None:
    v = _read(CG / "memory.max") or _read(CG / "memory" / "memory.limit_in_bytes")
    if not v or v == "max":
        return None
    n = int(v)
    # cgroup v1 reports a huge number when unlimited.
    if n >= psutil.virtual_memory().total:
        return None
    return n


def cgroup_cpu_usage_s() -> float | None:
    """Cumulative CPU seconds used by the whole container."""
    stat = _read(CG / "cpu.stat")
    if stat:
        for line in stat.splitlines():
            k, _, v = line.partition(" ")
            if k == "usage_usec":
                return int(v) / 1e6
    v1 = _read(CG / "cpuacct" / "cpuacct.usage") or _read(CG / "cpu,cpuacct" / "cpuacct.usage")
    if v1:
        return int(v1) / 1e9
    return None


def cgroup_mem_usage() -> int | None:
    v = _read(CG / "memory.current") or _read(CG / "memory" / "memory.usage_in_bytes")
    return int(v) if v else None


def affinity_cpus() -> int:
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:
        return os.cpu_count() or 1


def effective_cores() -> float:
    lim = cgroup_cpu_limit()
    aff = affinity_cpus()
    return min(lim, aff) if lim else float(aff)


def _cpu_model() -> str:
    info = _read(Path("/proc/cpuinfo")) or ""
    for key in ("model name", "Hardware", "Processor", "cpu model"):
        for line in info.splitlines():
            if line.lower().startswith(key.lower()):
                return line.split(":", 1)[1].strip()
    # ARM often only exposes implementer/part codes.
    impl = part = None
    for line in info.splitlines():
        if line.startswith("CPU implementer"):
            impl = line.split(":", 1)[1].strip()
        elif line.startswith("CPU part"):
            part = line.split(":", 1)[1].strip()
    if impl:
        return f"ARM implementer {impl} part {part}"
    return platform.processor() or "unknown"


def _cpu_flags() -> list[str]:
    info = _read(Path("/proc/cpuinfo")) or ""
    for line in info.splitlines():
        if line.startswith("flags") or line.startswith("Features"):
            flags = set(line.split(":", 1)[1].split())
            interesting = ["avx", "avx2", "avx512f", "avx512_vnni", "avx512_bf16", "amx_tile",
                           "fma", "sse4_2", "asimd", "sve", "sve2", "bf16", "i8mm"]
            return [f for f in interesting if f in flags]
    return []


def _pkg_version(name: str) -> str | None:
    try:
        from importlib.metadata import version

        return version(name)
    except Exception:
        return None


@lru_cache(maxsize=1)
def fingerprint() -> dict:
    vm = psutil.virtual_memory()
    mem_lim = cgroup_mem_limit()
    return {
        "host_label": os.environ.get("HOST_LABEL", ""),
        "host_os": os.environ.get("HOST_OS", ""),
        "host_cpu": os.environ.get("HOST_CPU", ""),
        "container_os": f"{platform.system()} {platform.release()}",
        "arch": platform.machine(),
        "cpu_model": _cpu_model(),
        "cpu_flags": _cpu_flags(),
        "logical_cpus_visible": psutil.cpu_count(logical=True),
        "physical_cpus_visible": psutil.cpu_count(logical=False),
        "affinity_cpus": affinity_cpus(),
        "cgroup_cpu_limit": cgroup_cpu_limit(),
        "effective_cores": effective_cores(),
        "memory_total_bytes": vm.total,
        "cgroup_memory_limit_bytes": mem_lim,
        "effective_memory_bytes": mem_lim or vm.total,
        "in_docker": Path("/.dockerenv").exists(),
        "python": platform.python_version(),
        "paddlepaddle": _pkg_version("paddlepaddle"),
        "paddleocr": _pkg_version("paddleocr"),
        "paddlex": _pkg_version("paddlex"),
        "pymupdf": _pkg_version("pymupdf"),
        "image_version": os.environ.get("APP_VERSION", "dev"),
    }


class Sampler:
    """Samples CPU and memory for a set of worker PIDs and the whole container."""

    def __init__(self):
        self._procs: dict[int, psutil.Process] = {}
        self._last_cg: tuple[float, float] | None = None

    def set_pids(self, pids: list[int]) -> None:
        keep = {}
        for pid in pids:
            p = self._procs.get(pid)
            if p is None:
                try:
                    p = psutil.Process(pid)
                    p.cpu_percent(None)  # prime
                except psutil.Error:
                    continue
            keep[pid] = p
        self._procs = keep

    def sample(self) -> dict:
        cpu = 0.0
        rss = 0
        per = {}
        for pid, p in list(self._procs.items()):
            try:
                c = p.cpu_percent(None) / 100.0
                r = p.memory_info().rss
            except psutil.Error:
                continue
            cpu += c
            rss += r
            per[pid] = r
        now = time.monotonic()
        cg_cores = None
        usage = cgroup_cpu_usage_s()
        if usage is not None:
            if self._last_cg:
                dt = now - self._last_cg[0]
                if dt > 0:
                    cg_cores = (usage - self._last_cg[1]) / dt
            self._last_cg = (now, usage)
        return {
            "worker_cpu_cores": round(cpu, 3),
            "worker_rss_bytes": rss,
            "max_worker_rss_bytes": max(per.values()) if per else 0,
            "container_cpu_cores": round(cg_cores, 3) if cg_cores is not None else None,
            "container_mem_bytes": cgroup_mem_usage(),
        }
