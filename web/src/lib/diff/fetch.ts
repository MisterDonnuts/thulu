// GET /tasks/{id}/diff with the ETag the daemon sends: the tab revalidates every time and a 304
// costs the daemon three rev-parse calls instead of a diff. lib/api.ts has no ETag support, so this
// talks to fetch directly and retries a 401 once the way api.ts does.

import { ApiError } from "../api";
import { apiBase, recoverFromUnauthorized } from "../auth";
import type { DiffResponse } from "./model";

export interface DiffQuery {
  stat?: boolean;
  project?: string;
  path?: string;
  // An approval id or "mine".
  from?: string;
}

export type DiffFetchResult = { status: 200; body: DiffResponse; etag: string } | { status: 304 };

export function diffPath(taskId: string, q: DiffQuery = {}): string {
  const params = new URLSearchParams();
  if (q.project) params.set("project", q.project);
  if (q.path) params.set("path", q.path);
  if (q.from) params.set("from", q.from);
  if (q.stat) params.set("stat", "1");
  const qs = params.toString();
  return `/tasks/${encodeURIComponent(taskId)}/diff${qs ? `?${qs}` : ""}`;
}

type Fetch = typeof fetch;

export async function fetchDiff(
  taskId: string,
  q: DiffQuery = {},
  etag?: string,
  deps: { fetch?: Fetch; recover?: () => Promise<boolean>; base?: string } = {},
): Promise<DiffFetchResult> {
  const doFetch = deps.fetch ?? ((...a: Parameters<Fetch>) => fetch(...a));
  const recover = deps.recover ?? recoverFromUnauthorized;
  const url = `${deps.base ?? apiBase()}${diffPath(taskId, q)}`;
  const send = () =>
    doFetch(url, {
      credentials: "include",
      headers: etag ? { "If-None-Match": etag } : {},
    });
  let resp = await send();
  if (resp.status === 401 && (await recover())) resp = await send();
  if (resp.status === 304) return { status: 304 };
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    let body: unknown;
    try {
      body = await resp.json();
      const e = body as { error?: string; message?: string };
      msg = e.error ?? e.message ?? msg;
    } catch {
      // deliberate: the body may not be JSON
    }
    throw new ApiError(resp.status, msg, body);
  }
  return {
    status: 200,
    body: (await resp.json()) as DiffResponse,
    etag: resp.headers.get("ETag") ?? "",
  };
}

// One {etag, body} per (task, query), in memory: a 304 answers with the body kept here.
export class DiffCache {
  private entries = new Map<string, { etag: string; body: DiffResponse }>();

  constructor(private readonly fetcher: typeof fetchDiff = fetchDiff) {}

  peek(taskId: string, q: DiffQuery = {}): DiffResponse | null {
    return this.entries.get(diffPath(taskId, q))?.body ?? null;
  }

  async get(taskId: string, q: DiffQuery = {}): Promise<DiffResponse> {
    const key = diffPath(taskId, q);
    const kept = this.entries.get(key);
    const res = await this.fetcher(taskId, q, kept?.etag);
    if (res.status === 304 && kept) return kept.body;
    if (res.status === 304) {
      // A 304 for a body this page never kept (another tab's ETag): ask again without it.
      const fresh = await this.fetcher(taskId, q);
      if (fresh.status === 304) throw new ApiError(304, "HTTP 304");
      this.entries.set(key, { etag: fresh.etag, body: fresh.body });
      return fresh.body;
    }
    this.entries.set(key, { etag: res.etag, body: res.body });
    return res.body;
  }

  clear(): void {
    this.entries.clear();
  }
}
