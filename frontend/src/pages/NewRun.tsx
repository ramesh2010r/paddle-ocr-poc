import { useEffect, useState } from "react";
import { api } from "../api";
import { navigate } from "../App";
import { bytes, load, save } from "../format";
import type { DatasetBrief, ParamDef, SystemInfo } from "../types";
import type { BenchmarkSettings } from "../useSettings";

export default function NewRun({ sys, settings }: { sys: SystemInfo | null; settings: BenchmarkSettings }) {
  const [sets, setSets] = useState<DatasetBrief[]>([]);
  const [dsId, setDsId] = useState<string>(() => load("ocrbench.dataset", ""));
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<DatasetBrief[]>("/datasets").then((d) => {
      setSets(d);
      setDsId((cur) => (d.some((x) => x.id === cur) ? cur : d[0]?.id ?? ""));
    }).catch((e) => setErr(String(e.message ?? e)));
  }, []);

  const { defs, values, err: settingsErr, sweep, workerCounts, overs } = settings;
  const cfg = values.config;
  const tst = values.testing;
  const cores = sys?.fingerprint.effective_cores ?? 0;
  const threads = Number(cfg.cpu_threads) || 1;
  const maxWorkers = Math.max(...workerCounts);

  const ds = sets.find((d) => d.id === dsId);
  const files = ds ? (Number(tst.max_files) ? Math.min(Number(tst.max_files), ds.file_count) : ds.file_count) : 0;
  const totalFiles = files * (Number(tst.iterations) || 1) * workerCounts.length;

  const changedList = (panelDefs: ParamDef[], vals: Record<string, unknown>) =>
    panelDefs.filter((d) => vals[d.key] !== undefined && vals[d.key] !== d.default);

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

  if (!defs) {
    const msg = settingsErr || err;
    return <div className="page">{msg ? <p className="error">{msg}</p> : <p className="muted">Loading…</p>}</div>;
  }

  const changedCfg = changedList(defs.config, cfg);
  const changedTst = changedList(defs.testing, tst);
  const allChanged = [...changedCfg.map((d) => ({ d, v: cfg[d.key] })), ...changedTst.map((d) => ({ d, v: tst[d.key] }))];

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
      {(err || settingsErr) && <p className="error">{err || settingsErr}</p>}
      {sweep.error && (
        <p className="warn small">
          Invalid worker sweep in <a href="#/settings">Settings</a>: {sweep.error}
        </p>
      )}
      {overs && (
        <p className="warn small">
          {maxWorkers} workers × {threads} threads = {maxWorkers * threads} threads on {cores} available cores. Expect contention; adjust in <a href="#/settings">Settings</a>.
        </p>
      )}

      <section className="card">
        <div className="row between wrap" style={{ marginBottom: 12 }}>
          <div>
            <h2 style={{ marginBottom: 2 }}>Active settings</h2>
            <p className="muted small" style={{ margin: 0 }}>
              Configured in the <a href="#/settings">Settings</a> tab.
            </p>
          </div>
          <a className="button" href="#/settings">Edit in Settings</a>
        </div>
        <div className="kpis">
          <div className="kpi">
            <div className="kpi-label">Models</div>
            <div className="kpi-value" style={{ fontSize: 14 }}>{String(cfg.det_model)}</div>
            <div className="kpi-sub">{String(cfg.rec_model)}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Workers × threads</div>
            <div className="kpi-value">{sweep.list.length ? sweep.list.join(", ") : String(cfg.workers)} × {threads}</div>
            <div className="kpi-sub">{sweep.list.length ? "Worker sweep" : "Single trial"}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Inference engine</div>
            <div className="kpi-value" style={{ fontSize: 15 }}>{String(cfg.engine)}</div>
            <div className="kpi-sub">PDF {String(cfg.pdf_dpi)} DPI</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Execution</div>
            <div className="kpi-value">{String(tst.iterations)} iter · {String(tst.warmup_runs)} warm-up</div>
            <div className="kpi-sub">{tst.run_label ? `Label: ${String(tst.run_label)}` : "No run label"}</div>
          </div>
        </div>
        {allChanged.length > 0 && (
          <div className="row wrap" style={{ marginTop: 12, gap: 6 }}>
            <span className="muted small">Modified from default:</span>
            {allChanged.map(({ d, v }) => (
              <span key={d.key} className="tag">
                {d.label}: {typeof v === "boolean" ? (v ? "On" : "Off") : String(v)}
              </span>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
