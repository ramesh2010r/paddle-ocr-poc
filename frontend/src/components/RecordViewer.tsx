import { useEffect, useMemo, useState } from "react";
import { diffWords } from "diff";
import { api } from "../api";
import { ms, pct } from "../format";
import type { RecordRow } from "../types";

interface Detail {
  record: RecordRow & { pages: (RecordRow["pages"][number])[] };
  text_pages: (string | null)[];
  text_from_iteration: number;
  ground_truth: string | null;
  ground_truth_meta?: { source: string; type?: string; label?: string; updated: number } | null;
  dataset_id: string;
}

type Tab = "text" | "diff" | "gt";

export default function RecordViewer({ runId, index, caseInsensitive, onClose }: { runId: string; index: number; caseInsensitive: boolean; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [page, setPage] = useState(0);
  const [tab, setTab] = useState<Tab>("text");
  useEffect(() => {
    api<Detail>(`/runs/${encodeURIComponent(runId)}/records/${index}`)
      .then((x) => { setD(x); if (x.ground_truth) setTab("diff"); })
      .catch((e) => setErr(e.message));
  }, [runId, index]);
  const dsId = d?.dataset_id ?? "";

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const ocrText = d ? d.text_pages.filter((t) => t !== null).join("\n") : "";
  const diff = useMemo(() => {
    if (!d?.ground_truth) return null;
    const norm = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
    return diffWords(norm(d.ground_truth), norm(ocrText), { ignoreCase: caseInsensitive });
  }, [d, ocrText, caseInsensitive]);

  const r = d?.record;
  const nPages = r ? Math.max(1, r.page_count || r.pages.length) : 1;

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body wide" onClick={(e) => e.stopPropagation()}>
        <header className="row between">
          <h3 className="mono">{r?.file ?? "…"}</h3>
          <button className="icon" onClick={onClose} aria-label="Close">✕</button>
        </header>
        {err && <p className="error">{err}</p>}
        {r && (
          <>
            <div className="row wrap gap small">
              <span>Total <strong>{ms(r.total_ms)}</strong></span>
              <span>OCR {ms(r.ocr_ms)}</span>
              <span>Decode/render {ms(r.read_ms)}</span>
              <span>Queue {ms(r.queue_ms)}</span>
              <span>Worker {r.worker}</span>
              <span>Iteration {r.iteration + 1}</span>
              <span>{r.boxes ?? 0} text boxes</span>
              <span>Confidence {r.mean_conf != null ? pct(r.mean_conf, 1) : "–"} (min {r.min_conf != null ? pct(r.min_conf, 1) : "–"})</span>
              {r.acc && <span>CER <strong>{pct(r.acc.cer, 2)}</strong> · WER {pct(r.acc.wer, 2)} · word F1 {pct(r.acc.word_f1, 1)}</span>}
            </div>
            {r.error && <pre className="error pre">{r.error}</pre>}
            <div className="split">
              <div className="pane">
                {nPages > 1 && (
                  <div className="row small gap">
                    <button disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
                    <span>Page {page + 1} / {nPages}{r.pages[page] ? ` · ${r.pages[page].width}×${r.pages[page].height}px · OCR ${ms(r.pages[page].ocr_ms)}` : ""}</span>
                    <button disabled={page >= nPages - 1} onClick={() => setPage(page + 1)}>›</button>
                  </div>
                )}
                {dsId && <img className="page-img" alt={`Page ${page + 1}`} src={`/api/datasets/${encodeURIComponent(dsId)}/files/${encodeURIComponent(r.file)}/pages/${page}.png`} />}
              </div>
              <div className="pane">
                <div className="tabs">
                  <button className={tab === "text" ? "active" : ""} onClick={() => setTab("text")}>Recognised text</button>
                  <button className={tab === "diff" ? "active" : ""} disabled={!d?.ground_truth} onClick={() => setTab("diff")}>Diff vs ground truth</button>
                  <button className={tab === "gt" ? "active" : ""} disabled={!d?.ground_truth} onClick={() => setTab("gt")}>Ground truth</button>
                </div>
                {tab === "text" && (
                  d && d.text_pages.some((t) => t !== null)
                    ? <pre className="text-box">{d.text_pages.map((t, i) => (nPages > 1 ? `── page ${i + 1} ──\n` : "") + (t ?? "")).join("\n\n")}</pre>
                    : <p className="muted small">Text was not stored for this run (turn on "Store recognised text").</p>
                )}
                {tab === "gt" && (
                  <>
                    {d?.ground_truth_meta && (
                      <p className="muted small">
                        Truth type: <span className={`tag ${d.ground_truth_meta.source === "upload" ? "gt-upload" : "ok"}`}>{d.ground_truth_meta.label ?? d.ground_truth_meta.source}</span>
                      </p>
                    )}
                    <pre className="text-box">{d?.ground_truth}</pre>
                  </>
                )}
                {tab === "diff" && diff && (
                  <>
                    <p className="muted small">
                      {d?.ground_truth_meta && (
                        <>Truth type: <span className={`tag ${d.ground_truth_meta.source === "upload" ? "gt-upload" : "ok"}`}>{d.ground_truth_meta.label ?? d.ground_truth_meta.source}</span> · </>
                      )}
                      <span className="del">struck red</span> = in ground truth but missed or misread; <span className="ins">green</span> = extra or misread in OCR. Whitespace normalised.
                    </p>
                    <div className="text-box diff">
                      {diff.map((p, i) => <span key={i} className={p.added ? "ins" : p.removed ? "del" : ""}>{p.value}</span>)}
                    </div>
                  </>
                )}
                {d && d.text_from_iteration !== r.iteration && <p className="muted small">Text shown is from iteration {d.text_from_iteration + 1}; later iterations store only a hash.</p>}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
