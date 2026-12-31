import { apiBase, csrfHeaders, recoverFromUnauthorized } from "./auth";

function isMutating(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

let writes = 0;

export function apiWriteCount(): number {
  return writes;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface RequestOpts {
  contentType?: string;
  parse?: "json" | "text";
  control?: boolean;
  signal?: AbortSignal;
  sendKey?: string;
  onHeaders?: (h: Headers) => void;
}

async function request<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  retry = true,
  opts: RequestOpts = {},
): Promise<T> {
  const headers: Record<string, string> = {
    ...(body !== undefined ? { "Content-Type": opts.contentType ?? "application/json" } : {}),
    ...(isMutating(method) ? csrfHeaders() : {}),
    ...(opts.sendKey ? { "Idempotency-Key": opts.sendKey } : {}),
  };

  const resp = await fetch(`${apiBase()}${path}`, {
    method,
    headers,
    credentials: "include",
    signal: opts.signal,
    body:
      body === undefined ? undefined : opts.contentType ? (body as string) : JSON.stringify(body),
  });

  if (resp.status === 401 && retry && (await recoverFromUnauthorized())) {
    return request<T>(method, path, body, false, opts);
  }

  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    let errBody: unknown;
    try {
      const j = (await resp.json()) as { error?: string; message?: string };
      errBody = j;
      msg = j.error ?? j.message ?? msg;
    } catch {
      errBody = undefined;
    }
    throw new ApiError(resp.status, msg, errBody);
  }
  if (isMutating(method) && !opts.control) writes++;
  opts.onHeaders?.(resp.headers);

  if (resp.status === 204) return undefined as T;

  if (opts.parse === "text") return (await resp.text()) as T;
  return resp.json() as Promise<T>;
}

const asked = new Map<string, Promise<unknown>>();
const held = new Map<string, { at: number; value: unknown }>();

function forgetAsked(): void {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    asked.clear();
    port1.close();
  };
  port2.postMessage(null);
}

function shared<T>(path: string): Promise<T> {
  const key = `${writes} ${path}`;
  let p = asked.get(key);
  if (!p) {
    if (asked.size === 0) forgetAsked();
    p = request("GET", path).finally(() => asked.delete(key));
    asked.set(key, p);
  }
  return p.then((v) => structuredClone(v) as T);
}

export const api = {
  get<T = unknown>(path: string, opts: { signal?: AbortSignal } = {}): Promise<T> {
    return opts.signal ? request<T>("GET", path, undefined, true, opts) : shared<T>(path);
  },
  async recent<T = unknown>(path: string, maxAgeMs = 15_000): Promise<T> {
    const key = `${writes} ${path}`;
    const hit = held.get(key);
    if (hit && Date.now() - hit.at < maxAgeMs) return structuredClone(hit.value) as T;
    const value = await shared<T>(path);
    for (const [k, v] of held) if (Date.now() - v.at > maxAgeMs) held.delete(k);
    held.set(key, { at: Date.now(), value: structuredClone(value) });
    return value;
  },
  async page<T = unknown>(
    path: string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<{ data: T; cursor: string }> {
    let cursor = "";
    const data = await request<T>("GET", path, undefined, true, {
      signal: opts.signal,
      onHeaders: (h) => (cursor = h.get("X-Next-Cursor") ?? ""),
    });
    return { data, cursor };
  },
  post<T = unknown>(path: string, body?: unknown, opts: { sendKey?: string } = {}): Promise<T> {
    return request<T>("POST", path, body, true, opts);
  },
  control<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>("POST", path, body, true, { control: true });
  },
  patch<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>("PATCH", path, body);
  },
  put<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>("PUT", path, body);
  },
  del<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>("DELETE", path, body);
  },
  getText(path: string, opts: { signal?: AbortSignal } = {}): Promise<string> {
    return request<string>("GET", path, undefined, true, { parse: "text", signal: opts.signal });
  },
  putText(path: string, body: string): Promise<unknown> {
    return request<unknown>("PUT", path, body, true, { contentType: "text/plain", parse: "text" });
  },
};
