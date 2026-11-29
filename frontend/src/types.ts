export type Group = "general" | "advanced";
export type PanelId = "config" | "testing";

export interface ParamDef {
  key: string;
  label: string;
  type: "int" | "float" | "bool" | "select" | "text";
  default: unknown;
  default_group: Group;
  help: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

export type Values = Record<string, unknown>;
export type Layout = Record<string, Group>;

export interface DatasetBrief {
  id: string;
  name: string;
  created: number;
  file_count: number;
  page_count: number;
  bytes: number;
  types: Record<string, number>;
  gt_count: number;
}

export interface DatasetFile {
  name: string;
  ext: string;
  size: number;
  pages: number;
  gt: { source: string; type?: string; label?: string; updated: number } | null;
}

export interface Dataset extends DatasetBrief {
  files: DatasetFile[];
  orphan_gt: string[];
}

export interface Dist {
  n: number;
  min: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
  std: number;
}

export interface Acc {
  gt_chars: number;
  gt_words: number;
  char_edits: number;
  word_edits: number;
  cer: number;
  wer: number;
  word_precision: number;
  word_recall: number;
  word_f1: number;
}

export interface RecordRow {
  trial: number;
  iteration: number;
  worker: number;
  file: string;
  ext: string;
  size: number;
  page_count: number;
  read_ms: number;
  ocr_ms: number;
  total_ms: number;
  queue_ms: number;
  boxes?: number;
  chars?: number;
  mean_conf?: number | null;
  min_conf?: number | null;
  low_conf?: number;
  text_hash?: string;
  error: string | null;
  acc?: Acc;
  pages: { width: number; height: number; read_ms: number; ocr_ms: number; boxes: number; low_conf: number; text?: string }[];
  has_text?: boolean;
}

export interface TrialSummary {
  workers: number;
  cpu_threads: number;
  status: string;
  files_total: number;
  files_ok: number;
  files_failed: number;
  pages_ok: number;
  wall_ms_total: number | null;
  files_per_min: number | null;
  pages_per_s: number | null;
  iterations: { index: number; wall_ms: number | null; files: number; done: number; failed: number; files_per_min: number | null; pages_per_s: number | null }[];
  total_ms: Dist | null;
  ocr_ms: Dist | null;
  read_ms: Dist | null;
  queue_ms: Dist | null;
  per_page_ocr_ms: Dist | null;
  by_type: Record<string, { files: number; pages: number; total_ms: Dist | null }>;
  accuracy: null | {
    files: number;
    cer_micro: number;
    wer_micro: number;
    cer: Dist | null;
    wer: Dist | null;
    word_f1_mean: number;
    word_recall_mean: number;
    word_precision_mean: number;
  };
  stability: null | { files_compared: number; stable: number; unstable: number; unstable_files: string[] };
  confidence: { mean: number | null; low_conf_lines: number; boxes: number };
  startup: {
    model_prepare_ms: number | null;
    pool_ready_ms: number | null;
    load_ms: Dist | null;
    first_warmup_ms: Dist | null;
    workers: { worker: number; pid: number; load_ms: number; warmup_ms: number[]; replacement?: boolean }[];
    restarts: number;
  };
  resources: {
    worker_cpu_cores_avg: number | null;
    worker_cpu_cores_peak: number | null;
    container_cpu_cores_avg: number | null;
    cpu_utilization_pct: number | null;
    worker_rss_peak_bytes: number | null;
    single_worker_rss_peak_bytes: number | null;
    container_mem_peak_bytes: number | null;
  };
  oversubscribed: boolean;
}

export interface Sample {
  t: number;
  trial: number;
  phase: string;
  worker_cpu_cores: number;
  worker_rss_bytes: number;
  container_cpu_cores: number | null;
  container_mem_bytes: number | null;
}

export interface Fingerprint {
  host_label: string;
  host_os: string;
  host_cpu: string;
  container_os: string;
  arch: string;
  cpu_model: string;
  cpu_flags: string[];
  logical_cpus_visible: number;
  physical_cpus_visible: number | null;
  affinity_cpus: number;
  cgroup_cpu_limit: number | null;
  effective_cores: number;
  memory_total_bytes: number;
  cgroup_memory_limit_bytes: number | null;
  effective_memory_bytes: number;
  in_docker: boolean;
  python: string;
  paddlepaddle: string | null;
  paddleocr: string | null;
  paddlex: string | null;
  pymupdf: string | null;
  image_version: string;
}

export interface RunBrief {
  id: string;
  label: string;
  dataset_id: string;
  dataset_name: string;
  created: number;
  finished: number | null;
  status: string;
  det_model: string;
  rec_model: string;
  workers: number[];
  cpu_threads: number;
  files_planned: number;
  iterations: number;
  best_files_per_min: number | null;
  best_workers: number | null;
  cer_micro: number | null;
  arch: string;
  cpu_model: string;
  effective_cores: number;
  host_label: string;
}

export interface RunState extends RunBrief {
  phase: string;
  error: string | null;
  config: Values;
  testing: Values;
  fingerprint: Fingerprint;
  trials: { index: number; workers: number; cpu_threads: number; status: string; iterations: { index: number; files: number; done: number; failed: number; wall_ms: number | null }[] }[];
  summaries: TrialSummary[];
  records_total: number;
  records_since: number;
  records: RecordRow[];
  samples: Sample[];
}

export interface SystemInfo {
  fingerprint: Fingerprint;
  limits: { max_files_per_dataset: number; max_file_mb: number };
  auth_required: boolean;
}
