import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import ParamPanel from "../components/ParamPanel";
import { navigate } from "../App";
import { bytes, load, save } from "../format";
import type { DatasetBrief, Group, Layout, PanelId, ParamDef, SystemInfo, Values } from "../types";

function defaultsOf(defs: ParamDef[]): Values {
  return Object.fromEntries(defs.map((d) => [d.key, d.default]));
}

export default function NewRun({ sys }: { sys: SystemInfo | null }) {
  const [defs, setDefs] = useState<Record<PanelId, ParamDef[]> | null>(null);
  const [layout, setLayout] = useState<Layout>({});
  const [values, setValues] = useState<Record<PanelId, Values>>({ config: {}, testing: {} });
  const [sets, setSets] = useState<DatasetBrief[]>([]);
  const [dsId, setDsId] = useState<string>(() => load("ocrbench.dataset", ""));
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api<Record<PanelId, ParamDef[]>>("/params"),
      api<Layout>("/layout"),
      api<DatasetBrief[]>("/datasets"),
    ]).then(([p, l, d]) => {
      setDefs(p);
      setLayout(l);
      setSets(d);
      const known = (panel: PanelId) => {
        const stored = load<Values>(`ocrbench.values.${panel}`, {});
        const base = defaultsOf(p[panel]);
        for (const k of Object.keys(stored)) if (k in base) base[k] = stored[k];
        return base;
      };
      setValues({ config: known("config"), testing: known("testing") });
      setDsId((cur) => (d.some((x) => x.id === cur) ? cur : d[0]?.id ?? ""));
    }).catch((e) => setErr(String(e.message ?? e)));
  }, []);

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

  const resetLayout = (panel: PanelId) => async () => setLayout(await api<Layout>("/layout/reset", { body: { panel } }));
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
    if (list.some((n) => !Number.isInteger(n) || n < 1 || n > 64)) return { list: [], error: "Use whole numbers from 1 to 64, separated by commas." };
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
  if (sweep.list.length) cfgWarn.workers = `Overridden by the worker sweep (${sweep.list.join(", ")}). ${cfgWarn.workers ?? ""}`;
  const tstWarn: Record<string, string> = {};
  if (sweep.error) tstWarn.sweep_workers = sweep.error;

  const ds = sets.find((d) => d.id === dsId);
  const files = ds ? (Number(tst.max_files) ? Math.min(Number(tst.max_files), ds.file_count) : ds.file_count) : 0;
  const totalFiles = files * (Number(tst.iterations) || 1) * workerCounts.length;

  const start = async () => {
    setErr("");
    setBusy(true);
    try {
      const r = await api<{ id: string }>("/runs", { body: { dataset_id: dsId, config: cfg, testing: tst } });
      navigate(`runs/${encodeURIComponent(r.id)}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!defs) return <div className="page">{err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}</div>;

  return (
    <div className="page">
      <div className="page-head">
        <h1>New benchmark</h1>
      </div>

      <section className="card run-bar">
        <div className="field">
          <label htmlFor="ds">Dataset</label>
          {sets.length ? (
            <select id="ds" value={dsId} onChange={(e) => { setDsId(e.target.value); save("ocrbench.dataset", e.target.value); }}>
              {sets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.file_count} files · {d.page_count} pages · {d.gt_count} with ground truth
                </option>
              ))}
            </select>
          ) : (
            <p className="muted">No datasets yet. <a href="#/datasets">Create one and upload invoices</a>.</p>
          )}
        </div>
        <div className="run-plan small">
          {ds && (
            <>
              <span>{files} file{files === 1 ? "" : "s"} × {Number(tst.iterations) || 1} iteration(s) × {workerCounts.length} trial(s) = <strong>{totalFiles}</strong> OCR jobs</span>
              <span className="muted">{bytes(ds.bytes)} · {Object.entries(ds.types).map(([k, v]) => `${v} ${k}`).join(", ")}</span>
              {ds.gt_count === 0 && <span className="muted">No ground truth: accuracy will not be reported.</span>}
            </>
          )}
        </div>
        <button className="primary big" disabled={!dsId || busy || !!sweep.error} onClick={start}>
          {busy ? "Starting…" : "Start benchmark"}
        </button>
      </section>
      {err && <p className="error">{err}</p>}

      <div className="panels">
        <ParamPanel
          panelId="config"
          title="Configuration"
          description="How PaddleOCR is run. These settings change processing speed and accuracy."
          defs={defs.config}
          layout={layout}
          values={cfg}
          onChange={change("config")}
          onMove={move}
          onResetLayout={resetLayout("config")}
          onResetValues={resetValues("config")}
          warnings={cfgWarn}
        />
        <ParamPanel
          panelId="testing"
          title="Testing parameters"
          description="How the benchmark is executed and measured."
          defs={defs.testing}
          layout={layout}
          values={tst}
          onChange={change("testing")}
          onMove={move}
          onResetLayout={resetLayout("testing")}
          onResetValues={resetValues("testing")}
          warnings={tstWarn}
        />
      </div>
    </div>
  );
}
