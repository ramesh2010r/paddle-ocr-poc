import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { api } from "../api";
import { bytes, date, ms, num, pct } from "../format";
import type { Dist, RecordRow, RunState, TrialSummary } from "../types";
import RecordViewer from "../components/RecordViewer";

const ACTIVE = new Set(["queued", "preparing", "running"]);

export default function RunDetail({ id }: { id: string }) {
  const [run, setRun] = useState<RunState | null>(null);
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [err, setErr] = useState("");
  const [trialIdx, setTrialIdx] = useState(0);
  const [viewIdx, setViewIdx] = useState<number | null>(null);
  const since = useRef(0);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    since.current = 0;
    setRecords([]);
    const tick = async () => {
      try {
        const r = await api<RunState>(`/runs/${encodeURIComponent(id)}?since=${since.current}`);
        if (stop) return;
        if (r.records.length) {
          setRecords((prev) => [...prev, ...r.records]);
          since.current = r.records_since + r.records.length;
        }
        setRun(r);
        setErr("");
        if (ACTIVE.has(r.status)) timer = setTimeout(tick, 1000);
      } catch (e) {
        if (stop) return;
        const status = (e as { status?: number }).status;
        setErr((e as Error).message);
        // Keep polling through transient failures (server restart, network blip); stop on 404/401.
        if (status !== 404 && status !== 401) timer = setTimeout(tick, 3000);
      }
    };
    tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [id]);

  useEffect(() => {
    if (!run) return;
    const running = run.trials.findIndex((t) => t.status === "running" || t.status === "starting");
    if (running >= 0 && ACTIVE.has(run.status)) setTrialIdx(running);
  }, [run?.trials.map((t) => t.status).join(), run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!run) return <div className="page">{err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}</div>;

  const totalJobs = run.files_planned * Number(run.testing.iterations) * run.trials.length;
  const active = ACTIVE.has(run.status);
  const s = run.summaries[trialIdx];
  const multi = run.trials.length > 1;

  return (
    <div className="page">
      <div className="page-head row between wrap">
        <div>
          <h1>{run.label || "Benchmark run"} <span className={`tag status-${run.status}`}>{run.status}</span></h1>
          <p className="muted small">
            {run.dataset_name} · {run.det_model} + {run.rec_model} · started {date(run.created)}
            {run.finished ? ` · finished ${date(run.finished)}` : ""} · id <span className="mono">{run.id}</span>
          </p>
        </div>
        <div className="row gap">
          {active && <button className="danger" onClick={() => api(`/runs/${encodeURIComponent(id)}/cancel`, { body: {} })}>Cancel run</button>}
          <a className="button" href={`/api/runs/${encodeURIComponent(id)}/export.csv`}>Export CSV</a>
          <a className="button" href={`/api/runs/${encodeURIComponent(id)}/export.json`}>Export JSON</a>
        </div>
      </div>

      {err && <p className="error small">Lost contact with the server ({err}). Retrying…</p>}

      {(active || run.error) && (
        <section className="card">
          <div className="row between small"><span>{run.phase}</span><span>{run.records_total} / {totalJobs} jobs</span></div>
          <div className="bar"><div style={{ width: `${(100 * run.records_total) / Math.max(1, totalJobs)}%` }} /></div>
          {run.error && <pre className="error pre">{run.error}</pre>}
        </section>
      )}

      {multi && <SweepSection run={run} trialIdx={trialIdx} setTrialIdx={setTrialIdx} />}

      {s && <TrialSection run={run} s={s} trialIdx={trialIdx} records={records} onView={setViewIdx} />}

      <MachineSection run={run} />

      {viewIdx !== null && <RecordViewer runId={run.id} index={viewIdx} caseInsensitive={Boolean(run.testing.acc_case_insensitive)} onClose={() => setViewIdx(null)} />}
    </div>
  );
}

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" | "bad" | "good" }) {
  return (
    <div className={`kpi ${tone ?? ""}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

function SweepSection({ run, trialIdx, setTrialIdx }: { run: RunState; trialIdx: number; setTrialIdx: (i: number) => void }) {
  const base = run.summaries[0];
  const data = run.summaries.map((s) => ({
    workers: s.workers,
    files_per_min: s.files_per_min,
    p50: s.total_ms?.p50 ?? null,
    p95: s.total_ms?.p95 ?? null,
    efficiency: base?.files_per_min && s.files_per_min ? (s.files_per_min / base.files_per_min) / (s.workers / base.workers) : null,
  }));
  return (
    <section className="card">
      <h2>Worker sweep</h2>
      <div className="charts-2">
        <div>
          <h3 className="chart-title">Throughput (files/min)</h3>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="workers" type="number" domain={["dataMin", "dataMax"]} ticks={data.map((d) => d.workers)} stroke="var(--muted)" fontSize={12} label={{ value: "workers", position: "insideBottomRight", offset: -4, fill: "var(--muted)", fontSize: 11 }} />
              <YAxis stroke="var(--muted)" fontSize={12} />
              <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)" }} />
              <Line type="monotone" dataKey="files_per_min" name="files/min" stroke="var(--c1)" strokeWidth={2} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div>
          <h3 className="chart-title">Per-file latency (ms)</h3>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="workers" stroke="var(--muted)" fontSize={12} />
              <YAxis stroke="var(--muted)" fontSize={12} />
              <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)" }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="p50" name="p50" fill="var(--c1)" />
              <Bar dataKey="p95" name="p95" fill="var(--c2)" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Trial</th><th className="num">Workers</th><th>Status</th><th className="num">Wall time</th><th className="num">Files/min</th><th className="num">Pages/s</th><th className="num">p50 / p95 per file</th><th className="num">Scaling efficiency</th><th className="num">CPU used</th><th className="num">Peak memory</th><th className="num">Failed</th></tr></thead>
          <tbody>
            {run.summaries.map((s, i) => (
              <tr key={i} className={i === trialIdx ? "selected" : ""} onClick={() => setTrialIdx(i)} style={{ cursor: "pointer" }}>
                <td>{i + 1}</td>
                <td className="num">{s.workers}{s.oversubscribed && <span className="warn" title="workers × threads exceeds available cores"> ⚠</span>}</td>
                <td><span className={`tag status-${s.status}`}>{s.status}</span></td>
                <td className="num">{ms(s.wall_ms_total)}</td>
                <td className="num">{num(s.files_per_min, 1)}</td>
                <td className="num">{num(s.pages_per_s, 2)}</td>
                <td className="num">{ms(s.total_ms?.p50)} / {ms(s.total_ms?.p95)}</td>
                <td className="num">{data[i].efficiency ? pct(data[i].efficiency, 0) : "–"}</td>
                <td className="num">{num(s.resources.worker_cpu_cores_avg, 1)} cores</td>
                <td className="num">{bytes(s.resources.worker_rss_peak_bytes)}</td>
                <td className="num">{s.files_failed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">Scaling efficiency = throughput gain ÷ worker increase, relative to trial 1. 100% is perfect linear scaling. Click a row to see that trial below.</p>
    </section>
  );
}

function TrialSection({ run, s, trialIdx, records, onView }: { run: RunState; s: TrialSummary; trialIdx: number; records: RecordRow[]; onView: (i: number) => void }) {
  const cores = run.effective_cores;
  const trialRecords = useMemo(
    () => records.map((r, i) => ({ r, i })).filter((x) => x.r.trial === trialIdx),
    [records, trialIdx],
  );
  return (
    <>
      <section className="card">
        <h2>{run.trials.length > 1 ? `Trial ${trialIdx + 1}: ` : ""}{s.workers} worker{s.workers === 1 ? "" : "s"} × {s.cpu_threads} thread{s.cpu_threads === 1 ? "" : "s"}</h2>
        {s.oversubscribed && <p className="warn small">Workers × threads ({s.workers * s.cpu_threads}) exceeds the {cores} cores available to the container, so workers compete for CPU.</p>}
        <div className="kpis">
          <Kpi label="Wall time" value={ms(s.wall_ms_total)} sub={`${s.iterations.filter((i) => i.wall_ms).length} iteration(s), excl. startup`} />
          <Kpi label="Throughput" value={`${num(s.files_per_min, 1)} files/min`} sub={`${num(s.pages_per_s, 2)} pages/s`} />
          <Kpi label="Per file (p50 / p95)" value={`${ms(s.total_ms?.p50)} / ${ms(s.total_ms?.p95)}`} sub={`max ${ms(s.total_ms?.max)}`} />
          <Kpi label="OCR per page (mean)" value={ms(s.per_page_ocr_ms?.mean)} sub={`p95 ${ms(s.per_page_ocr_ms?.p95)}`} />
          <Kpi label="Files OK / failed" value={`${s.files_ok} / ${s.files_failed}`} sub={`${s.pages_ok} pages · ${s.startup.restarts} worker restart(s)`} tone={s.files_failed ? "bad" : undefined} />
          <Kpi label="Character error rate" value={s.accuracy ? pct(s.accuracy.cer_micro, 2) : "–"} sub={s.accuracy ? `${s.accuracy.files} files with ground truth` : "no ground truth"} />
          <Kpi label="Word error rate" value={s.accuracy ? pct(s.accuracy.wer_micro, 2) : "–"} sub={s.accuracy ? `order-free word F1 ${pct(s.accuracy.word_f1_mean, 1)}` : undefined} />
          <Kpi label="Output stability" value={s.stability ? `${s.stability.stable}/${s.stability.files_compared}` : "–"} sub={s.stability ? "files with identical text across iterations" : "needs 2+ iterations"} tone={s.stability?.unstable ? "warn" : undefined} />
          <Kpi label="Mean confidence" value={s.confidence.mean !== null ? pct(s.confidence.mean, 1) : "–"} sub={`${s.confidence.low_conf_lines} low-confidence lines`} />
          <Kpi label="CPU used (avg)" value={`${num(s.resources.worker_cpu_cores_avg, 1)} cores`} sub={`${num(s.resources.cpu_utilization_pct, 0)}% of ${cores} · peak ${num(s.resources.worker_cpu_cores_peak, 1)}`} />
          <Kpi label="Peak memory" value={bytes(s.resources.worker_rss_peak_bytes)} sub={`all workers · ${bytes(s.resources.single_worker_rss_peak_bytes)} per worker`} />
          <Kpi label="Cold start" value={ms(s.startup.pool_ready_ms)} sub={`model load ${ms(s.startup.load_ms?.mean)} · 1st warm-up ${ms(s.startup.first_warmup_ms?.mean)}`} />
        </div>
      </section>

      <section className="card">
        <h2>Timing distribution</h2>
        <DistTable rows={[
          ["Total per file", s.total_ms],
          ["OCR per file", s.ocr_ms],
          ["OCR per page", s.per_page_ocr_ms],
          ["Decode / PDF render per file", s.read_ms],
          ["Queue wait", s.queue_ms],
          ...(s.accuracy ? [["CER per file (%)", scaleDist(s.accuracy.cer, 100)], ["WER per file (%)", scaleDist(s.accuracy.wer, 100)]] as [string, Dist | null][] : []),
        ]} />
        <div className="charts-2">
          <Histogram values={trialRecords.filter((x) => !x.r.error).map((x) => x.r.total_ms)} />
          <ResourceChart run={run} trial={trialIdx} />
        </div>
        {Object.keys(s.by_type).length > 1 && (
          <>
            <h3>By file type</h3>
            <DistTable rows={Object.entries(s.by_type).map(([k, v]) => [`${k.toUpperCase()} (${v.files} files, ${v.pages} pages)`, v.total_ms])} />
          </>
        )}
        {s.iterations.length > 1 && (
          <>
            <h3>Iterations</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>#</th><th className="num">Wall time</th><th className="num">Files/min</th><th className="num">Pages/s</th><th className="num">Failed</th></tr></thead>
                <tbody>{s.iterations.map((it) => (
                  <tr key={it.index}><td>{it.index + 1}</td><td className="num">{ms(it.wall_ms)}</td><td className="num">{num(it.files_per_min, 1)}</td><td className="num">{num(it.pages_per_s, 2)}</td><td className="num">{it.failed}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </>
        )}
        <details>
          <summary>Worker startup ({s.startup.workers.length})</summary>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Worker</th><th>PID</th><th className="num">Model load</th><th className="num">Warm-up inferences</th><th /></tr></thead>
              <tbody>{s.startup.workers.map((w) => (
                <tr key={w.worker}><td>{w.worker}</td><td>{w.pid}</td><td className="num">{ms(w.load_ms)}</td><td className="num">{w.warmup_ms.map((x) => ms(x)).join(", ") || "–"}</td><td>{w.replacement ? <span className="tag">replacement</span> : ""}</td></tr>
              ))}</tbody>
            </table>
          </div>
          {s.startup.model_prepare_ms !== null && <p className="muted small">Model preparation (includes first-time download): {ms(s.startup.model_prepare_ms)}</p>}
        </details>
        {s.stability && s.stability.unstable > 0 && (
          <p className="warn small">Text changed between iterations for: {s.stability.unstable_files.join(", ")}</p>
        )}
      </section>

      <FileTable rows={trialRecords} hasAcc={!!s.accuracy} onView={onView} />
    </>
  );
}

function scaleDist(d: Dist | null, k: number): Dist | null {
  if (!d) return null;
  return { ...d, min: d.min * k, mean: d.mean * k, p50: d.p50 * k, p90: d.p90 * k, p95: d.p95 * k, p99: d.p99 * k, max: d.max * k, std: d.std * k };
}

function DistTable({ rows }: { rows: [string, Dist | null][] }) {
  const isPct = (label: string) => label.includes("(%)");
  const f = (label: string, v: number) => (isPct(label) ? `${v.toFixed(2)}%` : ms(v));
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Metric</th><th className="num">n</th><th className="num">min</th><th className="num">mean</th><th className="num">p50</th><th className="num">p90</th><th className="num">p95</th><th className="num">p99</th><th className="num">max</th><th className="num">std dev</th></tr></thead>
        <tbody>
          {rows.map(([label, d]) => (
            <tr key={label}>
              <td>{label}</td>
              {d ? (
                <>
                  <td className="num">{d.n}</td>
                  {(["min", "mean", "p50", "p90", "p95", "p99", "max", "std"] as const).map((k) => <td key={k} className="num">{f(label, d[k])}</td>)}
                </>
              ) : <td colSpan={9} className="muted">no data</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Histogram({ values }: { values: number[] }) {
  const data = useMemo(() => {
    if (values.length < 2) return [];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const bins = Math.min(30, Math.max(5, Math.ceil(Math.sqrt(values.length))));
    const w = (hi - lo) / bins || 1;
    const out = Array.from({ length: bins }, (_, i) => ({ from: lo + i * w, label: ms(lo + (i + 0.5) * w), count: 0 }));
    for (const v of values) out[Math.min(bins - 1, Math.floor((v - lo) / w))].count++;
    return out;
  }, [values]);
  return (
    <div>
      <h3 className="chart-title">Per-file time distribution</h3>
      {data.length ? (
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="label" stroke="var(--muted)" fontSize={11} interval="preserveStartEnd" />
            <YAxis stroke="var(--muted)" fontSize={12} allowDecimals={false} />
            <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)" }} />
            <Bar dataKey="count" name="files" fill="var(--c1)" />
          </BarChart>
        </ResponsiveContainer>
      ) : <p className="muted small">Not enough files yet.</p>}
    </div>
  );
}

function ResourceChart({ run, trial }: { run: RunState; trial: number }) {
  const data = run.samples
    .filter((x) => x.trial === trial)
    .map((x) => ({ t: x.t, cpu: x.worker_cpu_cores, mem: Math.round(x.worker_rss_bytes / 1024 / 1024), phase: x.phase }));
  const step = Math.max(1, Math.ceil(data.length / 400));
  const thin = data.filter((_, i) => i % step === 0);
  return (
    <div>
      <h3 className="chart-title">Worker CPU (cores) and memory (MB) over time</h3>
      {thin.length ? (
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={thin} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="t" stroke="var(--muted)" fontSize={11} tickFormatter={(v) => `${Math.round(v)}s`} />
            <YAxis yAxisId="cpu" stroke="var(--c1)" fontSize={11} />
            <YAxis yAxisId="mem" orientation="right" stroke="var(--c2)" fontSize={11} />
            <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)" }} labelFormatter={(v) => `${v}s`} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line yAxisId="cpu" type="monotone" dataKey="cpu" name="CPU cores" stroke="var(--c1)" dot={false} strokeWidth={1.5} isAnimationActive={false} />
            <Line yAxisId="mem" type="monotone" dataKey="mem" name="Memory MB" stroke="var(--c2)" dot={false} strokeWidth={1.5} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      ) : <p className="muted small">No samples yet.</p>}
    </div>
  );
}

type SortKey = "file" | "total_ms" | "ocr_ms" | "per_page" | "queue_ms" | "pages" | "conf" | "cer" | "wer" | "f1";

function FileTable({ rows, hasAcc, onView }: { rows: { r: RecordRow; i: number }[]; hasAcc: boolean; onView: (i: number) => void }) {
  const [filter, setFilter] = useState("");
  const [onlyErr, setOnlyErr] = useState(false);
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: "total_ms", desc: true });
  const [page, setPage] = useState(0);
  const PER = 100;

  const agg = useMemo(() => {
    const by = new Map<string, { r: RecordRow; i: number }[]>();
    for (const x of rows) {
      const a = by.get(x.r.file) ?? [];
      a.push(x);
      by.set(x.r.file, a);
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return Array.from(by.entries()).map(([file, xs]) => {
      const ok = xs.filter((x) => !x.r.error).map((x) => x.r);
      const first = xs[0];
      const hashes = new Set(ok.map((r) => r.text_hash));
      return {
        file,
        idx: first.i,
        ext: first.r.ext,
        pages: first.r.page_count || ok[0]?.page_count || 0,
        runs: xs.length,
        total_ms: mean(ok.map((r) => r.total_ms)),
        ocr_ms: mean(ok.map((r) => r.ocr_ms)),
        per_page: mean(ok.filter((r) => r.page_count).map((r) => r.ocr_ms / r.page_count)),
        queue_ms: mean(ok.map((r) => r.queue_ms)),
        conf: mean(ok.map((r) => r.mean_conf ?? 0)),
        low: ok[0]?.low_conf ?? 0,
        cer: ok[0]?.acc?.cer ?? null,
        wer: ok[0]?.acc?.wer ?? null,
        f1: ok[0]?.acc?.word_f1 ?? null,
        stable: ok.length > 1 ? hashes.size === 1 : null,
        error: xs.find((x) => x.r.error)?.r.error ?? null,
      };
    });
  }, [rows]);

  const shown = useMemo(() => {
    const f = filter.toLowerCase();
    const xs = agg.filter((a) => a.file.toLowerCase().includes(f) && (!onlyErr || a.error));
    xs.sort((a, b) => {
      const va = a[sort.k] as number | string | null;
      const vb = b[sort.k] as number | string | null;
      if (va === vb) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      const c = va < vb ? -1 : 1;
      return sort.desc ? -c : c;
    });
    return xs;
  }, [agg, filter, onlyErr, sort]);

  useEffect(() => setPage(0), [filter, onlyErr, sort]);

  const H = ({ k, children, numCol = true }: { k: SortKey; children: string; numCol?: boolean }) => (
    <th className={`${numCol ? "num" : ""} sortable`} onClick={() => setSort((s) => ({ k, desc: s.k === k ? !s.desc : true }))}>
      {children}{sort.k === k ? (sort.desc ? " ▾" : " ▴") : ""}
    </th>
  );

  const pages = Math.ceil(shown.length / PER);
  return (
    <section className="card">
      <div className="row between wrap">
        <h2>Files ({agg.length})</h2>
        <div className="row gap">
          <input className="filter" placeholder="Filter files" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <label className="small"><input type="checkbox" checked={onlyErr} onChange={(e) => setOnlyErr(e.target.checked)} /> Failures only</label>
        </div>
      </div>
      <p className="muted small">Times are averaged over iterations. Click a file to see its pages, recognised text and differences from the ground truth.</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <H k="file" numCol={false}>File</H><H k="pages">Pages</H><H k="total_ms">Total</H><H k="ocr_ms">OCR</H>
              <H k="per_page">OCR/page</H><H k="queue_ms">Queue</H><H k="conf">Conf.</H>
              {hasAcc && <><H k="cer">CER</H><H k="wer">WER</H><H k="f1">Word F1</H></>}
              <th>Stable</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(page * PER, (page + 1) * PER).map((a) => (
              <tr key={a.file} className="clickable" onClick={() => onView(a.idx)}>
                <td className="mono">{a.file}</td>
                <td className="num">{a.pages}</td>
                <td className="num">{ms(a.total_ms)}</td>
                <td className="num">{ms(a.ocr_ms)}</td>
                <td className="num">{ms(a.per_page)}</td>
                <td className="num">{ms(a.queue_ms)}</td>
                <td className="num">{a.conf !== null ? pct(a.conf, 1) : "–"}</td>
                {hasAcc && <><td className="num">{pct(a.cer, 2)}</td><td className="num">{pct(a.wer, 2)}</td><td className="num">{pct(a.f1, 1)}</td></>}
                <td>{a.stable === null ? "–" : a.stable ? "yes" : <span className="warn">no</span>}</td>
                <td>{a.error ? <span className="error small" title={a.error}>{a.error.slice(0, 60)}</span> : <span className="ok-text small">ok</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="row gap center small">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Prev</button>
          <span>Page {page + 1} / {pages}</span>
          <button disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next ›</button>
        </div>
      )}
    </section>
  );
}

function MachineSection({ run }: { run: RunState }) {
  const f = run.fingerprint;
  const rows: [string, string][] = [
    ["Host label", f.host_label || "–"],
    ["Host OS (from run script)", f.host_os || "–"],
    ["Host CPU (from run script)", f.host_cpu || "–"],
    ["Container", `${f.container_os} · ${f.in_docker ? "Docker" : "not Docker"}`],
    ["Architecture", f.arch],
    ["CPU", f.cpu_model],
    ["CPU features", f.cpu_flags.join(", ") || "–"],
    ["CPUs visible / affinity / cgroup limit", `${f.logical_cpus_visible} logical, ${f.physical_cpus_visible ?? "?"} physical / ${f.affinity_cpus} / ${f.cgroup_cpu_limit ?? "none"}`],
    ["Effective cores", String(f.effective_cores)],
    ["Memory", `${bytes(f.memory_total_bytes)} visible · limit ${f.cgroup_memory_limit_bytes ? bytes(f.cgroup_memory_limit_bytes) : "none"}`],
    ["Versions", `Python ${f.python} · paddlepaddle ${f.paddlepaddle} · paddleocr ${f.paddleocr} · paddlex ${f.paddlex} · PyMuPDF ${f.pymupdf} · image ${f.image_version}`],
  ];
  return (
    <section className="card">
      <details>
        <summary><strong>Machine and settings used</strong></summary>
        <div className="charts-2">
          <table className="kv"><tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
          <div>
            <table className="kv"><tbody>
              {Object.entries(run.config).map(([k, v]) => <tr key={k}><th>{k}</th><td className="mono">{String(v)}</td></tr>)}
              {Object.entries(run.testing).map(([k, v]) => <tr key={k}><th>{k}</th><td className="mono">{String(v) || "–"}</td></tr>)}
            </tbody></table>
          </div>
        </div>
      </details>
    </section>
  );
}
