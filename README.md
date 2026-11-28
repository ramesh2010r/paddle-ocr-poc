# PaddleOCR Bench

A self-contained tool for benchmarking [PaddleOCR](https://www.paddleocr.ai) invoice reading on any machine
with Docker: laptops (macOS Intel / Apple Silicon, Windows, Linux) and servers (AWS, GCP, Azure, Hostinger
VPS, and others).

Upload up to 2000 invoices (PDF, JPG, PNG), choose the number of parallel workers, models and runtime
settings, and get per-file and overall timings, throughput, CPU and memory use, and accuracy against
ground-truth text.

- **Backend:** Python (FastAPI). A pool of OCR worker processes, each loading PaddleOCR once.
- **Frontend:** React, built into the same image.
- **CPU only.** One Docker image for `linux/amd64` and `linux/arm64`.

---

## Quick start

Requirements: Docker with the Compose plugin (Docker Desktop on macOS and Windows; Docker Engine on Linux).

**Linux / macOS**

```bash
git clone https://github.com/ramesh2010r/paddle-ocr-poc.git
```

```bash
cd paddle-ocr-poc && ./run.sh up --label "MacBook M1 Pro"
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/ramesh2010r/paddle-ocr-poc.git; cd paddle-ocr-poc
.\run.ps1 up -Label "Dell XPS 15"
```

Then open http://localhost:8000. The first build takes a few minutes; the first benchmark downloads the
selected models (about 30–150 MB) into a Docker volume, so later runs start immediately.

| Command | What it does |
|---|---|
| `./run.sh up` | Build (if needed) and start in the background |
| `./run.sh up --public` | Listen on all interfaces and require an access token (for servers) |
| `./run.sh up --port 9000` | Use another port |
| `./run.sh up --label "AWS c7i.2xlarge"` | Name this machine; shown on every result |
| `./run.sh up --cpus 4 --memory 8g` | Limit the container, to emulate a smaller machine |
| `./run.sh down` / `logs` / `status` / `rebuild` / `token` | Stop, follow logs, show status, rebuild from scratch, print the access token |

`run.ps1` takes the same commands with PowerShell-style flags: `-Public`, `-Port`, `-Label`, `-Cpus`, `-Memory`.
Settings are saved in `.env` and reused by later commands.

### On a cloud server or VPS

```bash
./run.sh up --public --label "Hostinger KVM 4"
```

The script prints an access token (also stored in `.env`). Open `http://<server-ip>:8000`, paste the
token once, and the browser stays signed in. Open port 8000 in the provider's firewall or security group.
Traffic is plain HTTP; put it behind a TLS reverse proxy or an SSH tunnel
(`ssh -L 8000:localhost:8000 user@server`, then run without `--public`) if the invoices are sensitive.

### Getting invoices onto a remote server

Uploading 2000 files through a browser to a remote server is slow. Instead, copy a folder into
`import/` next to `run.sh` (for example with `scp -r invoices/ user@server:paddle-ocr-poc/import/`), then
on the **Datasets** page choose **Import from server folder**.

---

## Using it

1. **Datasets** – create a dataset and drop in invoices (or a whole folder). Up to 2000 documents per
   dataset, 50 MB each (`MAX_FILE_MB` in `.env` changes this). Upload time is never part of a benchmark.
2. **Ground truth** (optional, needed for accuracy) – for `invoice-42.pdf`, add `invoice-42.txt` with the
   text it contains. You can upload `.txt` files alongside the documents, type or correct them in the
   viewer, or click **Create ground truth from PDF text layer** to extract the embedded text of digital
   PDFs. Scanned PDFs and images have no text layer and need a typed `.txt`.
3. **New benchmark** – pick a dataset, adjust settings, start. Only one run executes at a time, so runs
   never compete for CPU.
4. **Results** – live progress while running, then summaries, charts, a per-file table and a viewer showing
   each page, the recognised text and a diff against the ground truth. Export CSV (one row per file per
   iteration) or JSON (everything).

### General and advanced settings

Both panels, **Configuration** and **Testing parameters**, are split into **General** and **Advanced**.

- Each setting has a ↓/↑ button to move it to the other group. The layout is saved on the server, so it is
  the same in every browser and survives restarts. **Reset General/Advanced layout** restores the default.
- Each panel has its own **Show advanced** toggle. Hidden advanced settings still apply; the panel shows
  how many are hidden and how many differ from their defaults.
- Changed values are highlighted, can be reset individually, and are remembered in the browser.

---

## Configuration reference

Defaults in **bold**. "G" = starts in General, "A" = starts in Advanced.

| Setting | Group | Default | Effect on time |
|---|---|---|---|
| Parallel workers | G | **2** | Separate processes, each with its own copy of the models. Main throughput lever. |
| CPU threads per worker | G | **2** | Inference threads inside each worker. Keep workers × threads ≤ available cores; the UI warns when exceeded. |
| Detection model | G | **PP-OCRv6_small_det** | tiny / small / medium (v6), mobile / server (v5, v4). Bigger is slower, usually more accurate. |
| Recognition model | G | **PP-OCRv6_small_rec** | Same tiers, plus `en_PP-OCRv5_mobile_rec` for English-only text. |
| Inference engine | G | **paddle_static** | `onnxruntime` runs the same models exported to ONNX. Often much faster on ARM (see below). |
| PDF render DPI | G | **150** | Rasterisation resolution. Higher means more pixels and slower OCR, sometimes better accuracy on small print. |
| MKL-DNN acceleration | A | **on** | Paddle engine on x86 only. No effect on ARM. |
| MKL-DNN shape cache | A | **10** | Shapes oneDNN caches; mixed page sizes may benefit from more. |
| Detection resize mode / side limit | A | **max / 960** | Shrinks pages so the longest side is ≤ 960 px before detection. Largest single influence on detection time. |
| Recognition batch size | A | **6** | Text lines recognised per batch. |
| Detection thresholds / unclip ratio | A | **0.3 / 0.6 / 1.5** | Which regions count as text and how far boxes expand. |
| Recognition score threshold | A | **0.0** | Drops lines below this confidence. |
| Document orientation / unwarping / text-line orientation | A | **off** | Each adds a model pass. Turn on for rotated or photographed invoices. |
| Downscale images above (px) | A | **0 (off)** | Caps phone photos and high-DPI scans before OCR. |
| Max pages per PDF | A | **0 (all)** | OCR only the first N pages. |

## Testing parameters reference

| Parameter | Group | Default | Purpose |
|---|---|---|---|
| Run label | G | empty | Name shown in the results list. |
| Warm-up inferences per worker | G | **1** | Run before timing starts, so first-call overhead is reported separately as cold start. |
| Iterations | G | **1** | Repeat the dataset. Two or more enables the stability check and averages timings. |
| Worker sweep | G | empty | e.g. `1,2,4,8`: one trial per worker count, with throughput and scaling charts. |
| Limit to first N files | G | **0 (all)** | Quick runs on a subset. |
| Low-confidence threshold | A | **0.8** | Lines below this are counted as low-confidence. |
| Accuracy: ignore case / punctuation / whitespace | A | **on / off / off** | Normalisation before comparing with ground truth. |
| Shuffle file order / seed | A | **off / 42** | Repeatable random order. |
| Per-file timeout | A | **300 s** | A stuck worker is killed and replaced; the file is marked failed. |
| System sampling interval | A | **500 ms** | CPU and memory sampling rate. |
| Store recognised text | A | **on** | Keeps text for the viewer and diff (first iteration only; later iterations keep a hash). |

---

## Metrics

| Metric | Meaning |
|---|---|
| Wall time | From dispatching the first file to receiving the last, per iteration. Excludes worker startup. |
| Throughput | Files/min and pages/s over wall time. |
| Total / OCR / decode-render / queue per file | Total = decode or PDF render + OCR. Queue = time waiting for a free worker. |
| OCR per page | Normalises multi-page PDFs. |
| p50 / p90 / p95 / p99 / max / std dev | Distribution of each timing. |
| Cold start | Pool ready time; per-worker model load and first warm-up inference. Model preparation (including first download) is reported separately. |
| Scaling efficiency | (throughput gain) ÷ (worker increase) relative to the first trial of a sweep. |
| CPU used | Sum of worker process CPU, in cores; utilisation is relative to the cores the container may use. |
| Peak memory | Total across workers and per worker (RSS). Use it to size workers for a machine's RAM. |
| CER / WER | Character / word edit distance ÷ ground-truth length (order-sensitive). Reported micro-averaged (total edits ÷ total length) and per file. |
| Word precision / recall / F1 | Order-insensitive word overlap. On multi-column invoices OCR reading order can differ from a human transcription; this shows whether the words were read at all. |
| Output stability | Files whose recognised text was byte-identical across iterations. |
| Confidence | Mean recognition confidence and count of low-confidence lines (useful without ground truth). |
| Restarts / failures | Workers replaced after timeouts or crashes (e.g. out of memory) and files that failed. |

Every run records the machine: host label, host OS and CPU (from the run script), container architecture,
CPU model and features (AVX2, AVX-512, NEON…), visible / allowed cores, memory limits, and package versions.

---

## Notes for fair comparisons across machines

- **Docker Desktop (macOS, Windows) runs Linux in a VM.** The benchmark sees only the CPUs and memory the VM
  is given (Docker Desktop → Settings → Resources), not the whole host. Each result shows both.
- **Same versions everywhere.** PaddlePaddle is pinned to 3.2.2, the newest release with both x86_64 and
  aarch64 Linux wheels on PyPI, so x86 and ARM machines run the same version.
- **ARM CPUs** (Apple Silicon, AWS Graviton, Ampere on Azure/GCP/Hostinger): PaddlePaddle's ARM CPU
  kernels are slow and MKL-DNN does not exist there. In testing on an M1 Pro the `onnxruntime` engine was
  about 3× faster per inference at 8 threads (1.1 s vs 3.1 s) with identical text. Compare both engines on
  your hardware.
- **Oversubscription:** workers × threads above the core count usually lowers throughput. Use a worker sweep
  with 1–2 threads per worker to find the best split.
- Compare warm numbers with warm numbers. Startup is reported separately and never included in throughput.

---

## Development

Backend (needs Python 3.11 and the packages in `backend/requirements.txt`):

```bash
cd backend && DATA_DIR=../data uvicorn app.main:app --port 8000
```

Frontend with hot reload (proxies `/api` to port 8000):

```bash
cd frontend && npm install && npm run dev
```

Synthetic sample invoices with exact ground truth are in `samples/` (regenerate with
`docker run --rm -v "$PWD:/w" -w /w ocrbench:latest python scripts/make_samples.py samples`). They are
clean renders, so they show the tool works rather than how PaddleOCR handles real scans.

Layout:

```text
backend/app/
  main.py        HTTP API, auth, static frontend
  params.py      configuration and testing parameter definitions (groups, defaults, ranges)
  layout.py      General/Advanced placement, stored in /data/layout.json
  datasets.py    uploads, validation, ground truth, folder import
  runner.py      trials, iterations, worker pool, timeouts, cancellation
  worker.py      OCR worker process (loads PaddleOCR once)
  document.py    PDF rendering and image loading
  accuracy.py    CER, WER, word F1
  stats.py       summaries and percentiles
  sysinfo.py     machine fingerprint, cgroup limits, CPU/memory sampling
frontend/src/    React UI (ParamPanel is the General/Advanced panel)
```

Data lives in the `ocrbench-data` Docker volume: `datasets/`, `runs/`, `models/`, `layout.json`.
`docker volume rm paddle-ocr-poc_ocrbench-data` deletes everything (after `./run.sh down`).
