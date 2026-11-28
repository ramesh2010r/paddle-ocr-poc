export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    onUnauthorized?.();
    throw new ApiError(401, "Access token required");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  return handle<T>(res);
}

export async function uploadFiles(dsId: string, files: File[], signal?: AbortSignal) {
  const fd = new FormData();
  for (const f of files) fd.append("files", f, f.name);
  const res = await fetch(`/api/datasets/${encodeURIComponent(dsId)}/files`, {
    method: "POST",
    body: fd,
    credentials: "same-origin",
    signal,
  });
  return handle<UploadTally>(res);
}

export async function uploadGroundTruth(dsId: string, files: File[], signal?: AbortSignal) {
  const fd = new FormData();
  for (const f of files) fd.append("files", f, f.name);
  const res = await fetch(`/api/datasets/${encodeURIComponent(dsId)}/gt-upload`, {
    method: "POST",
    body: fd,
    credentials: "same-origin",
    signal,
  });
  return handle<UploadTally>(res);
}

export interface UploadTally {
  added: number;
  ground_truth: number;
  skipped: number;
  rejected: number;
  details: { name: string; status: string; reason?: string }[];
}
