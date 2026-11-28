"""Which group (general/advanced) each parameter is shown in.

Stored server-side so the layout survives restarts and is the same in any
browser. Only overrides of the default group are stored.
"""

from __future__ import annotations

import threading

from . import params
from .storage import LAYOUT_FILE, read_json, write_json

_lock = threading.Lock()


def get_layout() -> dict[str, str]:
    stored = read_json(LAYOUT_FILE, {}) or {}
    out = {}
    for key, p in params.ALL_PARAMS.items():
        g = stored.get(key, p["default_group"])
        out[key] = g if g in ("general", "advanced") else p["default_group"]
    return out


def set_group(key: str, group: str) -> dict[str, str]:
    if key not in params.ALL_PARAMS:
        raise KeyError(key)
    if group not in ("general", "advanced"):
        raise ValueError("group must be 'general' or 'advanced'")
    with _lock:
        stored = read_json(LAYOUT_FILE, {}) or {}
        if group == params.ALL_PARAMS[key]["default_group"]:
            stored.pop(key, None)
        else:
            stored[key] = group
        write_json(LAYOUT_FILE, stored)
    return get_layout()


def reset(panel: str | None = None) -> dict[str, str]:
    with _lock:
        stored = read_json(LAYOUT_FILE, {}) or {}
        if panel is None:
            stored = {}
        else:
            for p in params.PANELS[panel]:
                stored.pop(p["key"], None)
        write_json(LAYOUT_FILE, stored)
    return get_layout()
