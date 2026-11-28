import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { load, save } from "./format";
import type { Group, Layout, PanelId, ParamDef, SystemInfo, Values } from "./types";

function defaultsOf(defs: ParamDef[]): Values {
  return Object.fromEntries(defs.map((d) => [d.key, d.default]));
}

export interface BenchmarkSettings {
  defs: Record<PanelId, ParamDef[]> | null;
  layout: Layout;
  values: Record<PanelId, Values>;
  err: string;
  change: (panel: PanelId) => (key: string, v: unknown) => void;
  move: (key: string, group: Group) => Promise<void>;
  resetLayout: (panel: PanelId) => () => Promise<void>;
  resetValues: (panel: PanelId) => () => void;
  sweep: { list: number[]; error: string };
  workerCounts: number[];
  overs: boolean;
  cfgWarn: Record<string, string>;
  tstWarn: Record<string, string>;
}

export function useSettings(sys: SystemInfo | null, enabled: boolean): BenchmarkSettings {
  const [defs, setDefs] = useState<Record<PanelId, ParamDef[]> | null>(null);
  const [layout, setLayout] = useState<Layout>({});
  const [values, setValues] = useState<Record<PanelId, Values>>({ config: {}, testing: {} });
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    Promise.all([
      api<Record<PanelId, ParamDef[]>>("/params"),
      api<Layout>("/layout"),
    ]).then(([p, l]) => {
      if (cancelled) return;
      setDefs(p);
      setLayout(l);
      const known = (panel: PanelId) => {
        const stored = load<Values>(`ocrbench.values.${panel}`, {});
        const base = defaultsOf(p[panel]);
        for (const k of Object.keys(stored)) if (k in base) base[k] = stored[k];
        return base;
      };
      setValues({ config: known("config"), testing: known("testing") });
      setErr("");
    }).catch((e) => {
      if (!cancelled) setErr(String(e.message ?? e));
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const change = (panel: PanelId) => (key: string, v: unknown) => {
    setValues((all) => {
      const next = { ...all, [panel]: { ...all[panel], [key]: v } };
      save(`ocrbench.values.${panel}`, next[panel]);
      return next;
    });
  };

  const move = async (key: string, group: Group) => {
    setLayout((l) => ({ ...l, [key]: group }));
    try {
      setLayout(await api<Layout>("/layout", { method: "PUT", body: { key, group } }));
    } catch (e) {
      setErr(`Could not save layout: ${(e as Error).message}`);
    }
  };

  const resetLayout = (panel: PanelId) => async () => {
    try {
      setLayout(await api<Layout>("/layout/reset", { body: { panel } }));
    } catch (e) {
      setErr(`Could not reset layout: ${(e as Error).message}`);
    }
  };

  const resetValues = (panel: PanelId) => () => {
    if (!defs) return;
    const d = defaultsOf(defs[panel]);
    save(`ocrbench.values.${panel}`, d);
    setValues((all) => ({ ...all, [panel]: d }));
  };

  const cores = sys?.fingerprint.effective_cores ?? 0;
  const cfg = values.config;
  const tst = values.testing;

  const sweep = useMemo(() => {
    const t = String(tst.sweep_workers ?? "").trim();
    if (!t) return { list: [] as number[], error: "" };
    const parts = t.split(",").map((s) => s.trim()).filter(Boolean);
    const list = parts.map(Number);
    if (list.some((n) => !Number.isInteger(n) || n < 1 || n > 64)) {
      return { list: [], error: "Use whole numbers from 1 to 64, separated by commas." };
    }
    return { list, error: "" };
  }, [tst.sweep_workers]);

  const workerCounts = sweep.list.length ? sweep.list : [Number(cfg.workers) || 1];
  const maxWorkers = Math.max(...workerCounts);
  const threads = Number(cfg.cpu_threads) || 1;
  const overs = cores > 0 && maxWorkers * threads > cores;

  const cfgWarn: Record<string, string> = {};
  if (overs) {
    const msg = `${maxWorkers} workers × ${threads} threads = ${maxWorkers * threads} threads on ${cores} available cores. Expect contention; throughput may drop.`;
    cfgWarn.cpu_threads = msg;
    cfgWarn.workers = msg;
  }
  if (sweep.list.length) {
    cfgWarn.workers = `Overridden by the worker sweep (${sweep.list.join(", ")}). ${cfgWarn.workers ?? ""}`;
  }
  const tstWarn: Record<string, string> = {};
  if (sweep.error) tstWarn.sweep_workers = sweep.error;

  return {
    defs,
    layout,
    values,
    err,
    change,
    move,
    resetLayout,
    resetValues,
    sweep,
    workerCounts,
    overs,
    cfgWarn,
    tstWarn,
  };
}
