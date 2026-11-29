import { useCallback, useEffect, useRef, useState } from "react";
import { api, uploadFiles, uploadGroundTruth, type UploadTally } from "../api";
import { bytes, date } from "../format";
import type { Dataset, DatasetBrief, SystemInfo } from "../types";

const DOC_EXT = /\.(pdf|jpe?g|png)$/i;
const GT_EXT = /\.txt$/i;
const BATCH = 10;
const PARALLEL = 3;

export default function Datasets({ sys }: { sys: SystemInfo | null }) {
  const [list, setList] = useState<DatasetBrief[]>([]);
  const [sel, setSel] = useState<string>("");
  const [ds, setDs] = useState<Dataset | null>(null);
  const [newName, setNewName] = useState("");
  const [err, setErr] = useState("");

  const refreshList = useCallback(async () => {
    const l = await api<DatasetBrief[]>("/datasets");
    setList(l);
    setSel((cur) => (cur && l.some((d) => d.id === cur) ? cur : l[0]?.id ?? ""));
  }, []);

  const refreshDs = useCallback(async () => {
    if (!sel) return setDs(null);
    try {
      setDs(await api<Dataset>(`/datasets/${encodeURIComponent(sel)}`));
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [sel]);

  useEffect(() => { refreshList().catch((e) => setErr(e.message)); }, [refreshList]);
  useEffect(() => { refreshDs(); }, [refreshDs]);

  const create = async () => {
    if (!newName.trim()) return;
    const d = await api<DatasetBrief>("/datasets", { body: { name: newName.trim() } });
    setNewName("");
    await refreshList();
    setSel(d.id);
  };

  return (
    <div className="page">
      <div className="page-head"><h1>Datasets</h1></div>
      {err && <p className="error">{err}</p>}
      <div className="ds-layout">
        <aside className="card ds-list">
          <form className="row" onSubmit={(e) => { e.preventDefault(); create(); }}>
            <input placeholder="New dataset name" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button className="primary" type="submit" disabled={!newName.trim()}>Create</button>
          </form>
          <ul>
            {list.map((d) => (
              <li key={d.id}>
                <button className={d.id === sel ? "ds-item active" : "ds-item"} onClick={() => setSel(d.id)}>
                  <strong>{d.name}</strong>
                  <span className="muted small">{d.file_count} files · {d.page_count} pages · GT {d.gt_count}</span>
                </button>
              </li>
            ))}
            {!list.length && <li className="muted small">No datasets yet.</li>}
          </ul>
        </aside>
        {ds ? (
          <DatasetView key={ds.id} ds={ds} sys={sys} onChange={async () => { await refreshDs(); await refreshList(); }} />
        ) : (
          <section className="card"><p className="muted">Create a dataset to upload invoices.</p></section>
        )}
      </div>
    </div>
  );
}

function DatasetView({ ds, sys, onChange }: { ds: Dataset; sys: SystemInfo | null; onChange: () => Promise<void> }) {
  const limit = sys?.limits.max_files_per_dataset ?? 2000;
  const [prog, setProg] = useState<{ done: number; total: number; tally: UploadTally } | null>(null);
  const [notice, setNotice] = useState("");
  const [drag, setDrag] = useState(false);
  const [filter, setFilter] = useState("");
  const [viewer, setViewer] = useState<string | null>(null);
  const [folders, setFolders] = useState<{ folder: string; documents: number; ground_truth: number }[]>([]);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => { api<typeof folders>("/import-folders").then(setFolders).catch(() => undefined); }, []);

  const runBatches = async (
    items: File[],
    sender: (batch: File[], signal: AbortSignal) => Promise<UploadTally>,
    tally: UploadTally,
    total: number,
    doneRef: { count: number },
  ) => {
    const batches: File[][] = [];
    for (let i = 0; i < items.length; i += BATCH) batches.push(items.slice(i, i + BATCH));
    let next = 0;
    const workerFn = async () => {
      while (next < batches.length) {
        const b = batches[next++];
        try {
          const r = await sender(b, abort.current!.signal);
          tally.added += r.added; tally.ground_truth += r.ground_truth;
          tally.skipped += r.skipped; tally.rejected += r.rejected;
          tally.details.push(...r.details);
        } catch (e) {
          if ((e as Error).name === "AbortError") return;
          tally.rejected += b.length;
          tally.details.push(...b.map((f) => ({ name: f.name, status: "rejected", reason: (e as Error).message })));
        }
        doneRef.count += b.length;
        setProg({ done: doneRef.count, total, tally: { ...tally } });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, workerFn));
  };

  const upload = async (all: File[]) => {
    const docs = all.filter((f) => DOC_EXT.test(f.name));
    const gts = all.filter((f) => GT_EXT.test(f.name));
    const ignored = all.length - docs.length - gts.length;
    const room = Math.max(0, limit - ds.file_count);
    const keptDocs = docs.slice(0, room);
    const total = keptDocs.length + gts.length;
    const notes = [];
    if (docs.length > room) notes.push(`${docs.length - room} file(s) not uploaded: the dataset limit is ${limit} files.`);
    if (ignored) notes.push(`${ignored} file(s) ignored: only PDF, JPG, PNG and .txt ground truth are accepted.`);
    setNotice(notes.join(" "));
    if (!total) return;

    const tally: UploadTally = { added: 0, ground_truth: 0, skipped: 0, rejected: 0, details: [] };
    const doneRef = { count: 0 };
    setProg({ done: 0, total, tally });
    abort.current = new AbortController();
    // Upload documents first so .txt ground-truth files can match newly added PDFs/images by filename.
    if (keptDocs.length) {
      await runBatches(keptDocs, (b, sig) => uploadFiles(ds.id, b, sig), tally, total, doneRef);
    }
    if (gts.length && !abort.current.signal.aborted) {
      await runBatches(gts, (b, sig) => uploadGroundTruth(ds.id, b, sig), tally, total, doneRef);
    }
    abort.current = null;
    await onChange();
  };

  const uploadGtOnly = async (all: File[]) => {
    const gts = all.filter((f) => GT_EXT.test(f.name));
    const ignored = all.length - gts.length;
    if (!gts.length) {
      setNotice(ignored ? `${ignored} non-.txt file(s) ignored. Choose .txt files matching PDF or image filenames.` : "");
      return;
    }
    setNotice(ignored ? `${ignored} non-.txt file(s) ignored.` : "");
    const tally: UploadTally = { added: 0, ground_truth: 0, skipped: 0, rejected: 0, details: [] };
    const doneRef = { count: 0 };
    setProg({ done: 0, total: gts.length, tally });
    abort.current = new AbortController();
    await runBatches(gts, (b, sig) => uploadGroundTruth(ds.id, b, sig), tally, gts.length, doneRef);
    abort.current = null;
    await onChange();
  };

  const fromTextLayer = async () => {
    const r = await api<{ created: string[]; skipped_existing: string[]; no_text_layer: string[] }>(
      `/datasets/${encodeURIComponent(ds.id)}/gt-from-text-layer`, { body: { overwrite: false } });
    setNotice(`Ground truth created for ${r.created.length} PDF(s). ${r.skipped_existing.length} already had ground truth. ${r.no_text_layer.length} have no text layer (scanned) and need a hand-made .txt.`);
    await onChange();
  };

  const importFolder = async (folder: string) => {
    setNotice(`Importing ${folder}…`);
    const r = await api<UploadTally>(`/datasets/${encodeURIComponent(ds.id)}/import`, { body: { folder } });
    setNotice(`Imported: ${r.added} files, ${r.ground_truth} ground truth, ${r.skipped} skipped, ${r.rejected} rejected.`);
    await onChange();
  };

  const del = async () => {
    if (!confirm(`Delete dataset "${ds.name}" and its ${ds.file_count} files? Runs that used it are kept.`)) return;
    await api(`/datasets/${encodeURIComponent(ds.id)}`, { method: "DELETE" });
    await onChange();
  };

  const shown = ds.files.filter((f) => f.name.toLowerCase().includes(filter.toLowerCase()));
  const uploading = prog && prog.done < prog.total;

  return (
    <section className="card ds-view">
      <header className="row between">
        <div>
          <h2>{ds.name}</h2>
          <p className="muted small">
            {ds.file_count} / {limit} files · {ds.page_count} pages · {bytes(ds.bytes)} · ground truth for {ds.gt_count} · created {date(ds.created)}
          </p>
        </div>
        <button className="danger" onClick={del}>Delete dataset</button>
      </header>

      <div
        className={`dropzone ${drag ? "drag" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); upload(Array.from(e.dataTransfer.files)); }}
      >
        <p><strong>Drop invoices here</strong> (PDF, JPG, PNG; up to {limit} per dataset, {sys?.limits.max_file_mb ?? 50} MB each)</p>
        <p className="muted small">Add <code>invoice-name.txt</code> next to <code>invoice-name.pdf</code> to give it ground truth for accuracy checks.</p>
        <div className="row center">
          <label className="button">
            Choose files
            <input type="file" multiple hidden accept=".pdf,.jpg,.jpeg,.png,.txt" onChange={(e) => { upload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          </label>
          <label className="button">
            Choose folder
            <input type="file" multiple hidden
              // @ts-expect-error non-standard but widely supported
              webkitdirectory=""
              onChange={(e) => { upload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          </label>
        </div>
      </div>

      {prog && (
        <div className="upload-progress">
          <div className="bar"><div style={{ width: `${(100 * prog.done) / Math.max(1, prog.total)}%` }} /></div>
          <div className="row between small">
            <span>{prog.done} / {prog.total} uploaded · {prog.tally.added} added · {prog.tally.ground_truth} ground truth · {prog.tally.skipped} skipped · {prog.tally.rejected} rejected</span>
            {uploading && <button className="link" onClick={() => abort.current?.abort()}>Cancel</button>}
          </div>
          {prog.tally.details.length > 0 && (
            <details className="small">
              <summary>{prog.tally.details.length} file(s) not added</summary>
              <ul>{prog.tally.details.slice(0, 200).map((d, i) => <li key={i}>{d.name}: {d.status} {d.reason ? `– ${d.reason}` : ""}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      {notice && <p className="notice small">{notice}</p>}

      <div className="row wrap gap">
        <button onClick={fromTextLayer} disabled={!ds.files.some((f) => f.ext === "pdf" && (!f.gt || f.gt.source === "upload"))}>
          Create ground truth from PDF text layer
        </button>
        <label className={`button ${ds.file_count === 0 || uploading ? "disabled" : ""}`} title="Upload .txt files matched by filename to PDF and image files. Existing PDF text layer or manual truth is preferred.">
          Upload ground truth (.txt)
          <input
            type="file"
            multiple
            hidden
            disabled={ds.file_count === 0 || Boolean(uploading)}
            accept=".txt"
            onChange={(e) => { uploadGtOnly(Array.from(e.target.files ?? [])); e.target.value = ""; }}
          />
        </label>
        <label className={`button ${ds.file_count === 0 || uploading ? "disabled" : ""}`} title="Choose a folder of .txt ground-truth files matched by filename.">
          Upload GT folder
          <input
            type="file"
            multiple
            hidden
            disabled={ds.file_count === 0 || Boolean(uploading)}
            // @ts-expect-error non-standard but widely supported
            webkitdirectory=""
            onChange={(e) => { uploadGtOnly(Array.from(e.target.files ?? [])); e.target.value = ""; }}
          />
        </label>
        {folders.length > 0 && (
          <select defaultValue="" onChange={(e) => { if (e.target.value) importFolder(e.target.value); e.target.value = ""; }}>
            <option value="">Import from server folder…</option>
            {folders.map((f) => <option key={f.folder} value={f.folder}>{f.folder === "." ? "(import root)" : f.folder} – {f.documents} docs, {f.ground_truth} txt</option>)}
          </select>
        )}
      </div>

      <div className="row between">
        <input className="filter" placeholder="Filter files" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="muted small">{shown.length} shown</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>File</th><th>Type</th><th className="num">Pages</th><th className="num">Size</th><th>Truth type</th><th /></tr></thead>
          <tbody>
            {shown.slice(0, 500).map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td>{f.ext}</td>
                <td className="num">{f.pages}</td>
                <td className="num">{bytes(f.size)}</td>
                <td>
                  {f.gt ? (
                    <span className={`tag ${f.gt.source === "upload" ? "gt-upload" : "ok"}`} title={`Source: ${f.gt.source}`}>
                      {f.gt.label ?? f.gt.source}
                    </span>
                  ) : (
                    <span className="tag">none</span>
                  )}
                </td>
                <td className="actions">
                  <button className="link" onClick={() => setViewer(f.name)}>{f.gt ? "View / edit" : "Add ground truth"}</button>
                  <button className="link danger-text" onClick={async () => {
                    await api(`/datasets/${encodeURIComponent(ds.id)}/files/${encodeURIComponent(f.name)}`, { method: "DELETE" });
                    await onChange();
                  }}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length > 500 && <p className="muted small">Showing first 500; use the filter to find others.</p>}
      </div>
      {ds.orphan_gt.length > 0 && (
        <p className="muted small">Ground truth without a matching file: {ds.orphan_gt.join(", ")}</p>
      )}
      {viewer && <GtEditor ds={ds} name={viewer} onClose={async () => { setViewer(null); await onChange(); }} />}
    </section>
  );
}

function GtEditor({ ds, name, onClose }: { ds: Dataset; name: string; onClose: () => void }) {
  const file = ds.files.find((f) => f.name === name)!;
  const stem = name.replace(/\.[^.]+$/, "").toLowerCase();
  const [text, setText] = useState("");
  const [page, setPage] = useState(0);
  const [saved, setSaved] = useState("");

  useEffect(() => {
    if (!file.gt) return;
    api<{ text: string }>(`/datasets/${encodeURIComponent(ds.id)}/gt/${encodeURIComponent(stem)}`).then((r) => setText(r.text));
  }, [ds.id, stem, file.gt]);

  const saveGt = async () => {
    await api(`/datasets/${encodeURIComponent(ds.id)}/gt/${encodeURIComponent(stem)}`, { method: "PUT", body: { text } });
    setSaved("Saved as manual edit.");
  };

  const deleteGt = async () => {
    await api(`/datasets/${encodeURIComponent(ds.id)}/gt/${encodeURIComponent(stem)}`, { method: "DELETE" });
    setText("");
    setSaved("Ground truth removed.");
  };

  const uploadSingleTxt = async (f: File) => {
    const renamed = new File([f], `${stem}.txt`, { type: "text/plain" });
    const res = await uploadGroundTruth(ds.id, [renamed]);
    if (res.ground_truth > 0) {
      setText(await f.text());
      setSaved("Uploaded .txt ground truth.");
    } else {
      const reason = res.details[0]?.reason ?? "skipped";
      setSaved(`Not applied: ${reason}`);
    }
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body wide" onClick={(e) => e.stopPropagation()}>
        <header className="row between">
          <h3 className="mono">{name}</h3>
          <button className="icon" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="split">
          <div className="pane">
            {file.pages > 1 && (
              <div className="row small gap">
                <button disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
                <span>Page {page + 1} / {file.pages}</span>
                <button disabled={page >= file.pages - 1} onClick={() => setPage(page + 1)}>›</button>
              </div>
            )}
            <img className="page-img" alt={`Page ${page + 1}`} src={`/api/datasets/${encodeURIComponent(ds.id)}/files/${encodeURIComponent(name)}/pages/${page}.png`} />
          </div>
          <div className="pane">
            <p className="muted small">Ground truth text for the whole document. Line breaks and spacing are normalised before comparison.</p>
            <textarea value={text} onChange={(e) => { setText(e.target.value); setSaved(""); }} spellCheck={false} />
            <div className="row wrap gap">
              <button className="primary" onClick={saveGt}>Save ground truth</button>
              <label className="button">
                Upload .txt
                <input type="file" hidden accept=".txt" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSingleTxt(f); e.target.value = ""; }} />
              </label>
              {file.gt && <button className="danger" onClick={deleteGt}>Remove truth</button>}
              {file.gt && <span className="muted small">Truth type: <strong>{file.gt.label ?? file.gt.source}</strong></span>}
              {saved && <span className="ok-text small">{saved}</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
