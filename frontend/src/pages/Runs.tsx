import { useEffect, useState } from "react";
import { api } from "../api";
import { date, num, pct } from "../format";
import type { RunBrief } from "../types";

export default function Runs() {
  const [runs, setRuns] = useState<RunBrief[] | null>(null);
  const [err, setErr] = useState("");

  const refresh = () => api<RunBrief[]>("/runs").then(setRuns).catch((e) => setErr(e.message));
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, []);

  const del = async (r: RunBrief) => {
    if (!confirm(`Delete run ${r.label || r.id}? Its results cannot be recovered.`)) return;
    try {
      await api(`/runs/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="page">
      <div className="page-head"><h1>Results</h1></div>
      {err && <p className="error">{err}</p>}
      <section className="card">
        {!runs ? <p className="muted">Loading…</p> : !runs.length ? (
          <p className="muted">No runs yet. <a href="#/new">Start a benchmark</a>.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Started</th><th>Label</th><th>Status</th><th>Dataset</th><th>Models</th><th>Workers × threads</th>
                  <th className="num">Files</th><th className="num">Best files/min</th><th className="num">CER</th><th>Machine</th><th />
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td><a href={`#/runs/${encodeURIComponent(r.id)}`}>{date(r.created)}</a></td>
                    <td>{r.label || <span className="muted">–</span>}</td>
                    <td><span className={`tag status-${r.status}`}>{r.status}</span></td>
                    <td>{r.dataset_name}</td>
                    <td className="small mono">{r.det_model}<br />{r.rec_model}</td>
                    <td>{r.workers.join(", ")} × {r.cpu_threads}</td>
                    <td className="num">{r.files_planned} × {r.iterations}</td>
                    <td className="num">{num(r.best_files_per_min, 1)}{r.best_workers && r.workers.length > 1 ? ` @${r.best_workers}w` : ""}</td>
                    <td className="num">{pct(r.cer_micro, 2)}</td>
                    <td className="small">{r.host_label || r.arch} · {r.effective_cores} cores</td>
                    <td className="actions">
                      <a className="link" href={`/api/runs/${encodeURIComponent(r.id)}/export.csv`}>CSV</a>
                      <button className="link danger-text" onClick={() => del(r)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
