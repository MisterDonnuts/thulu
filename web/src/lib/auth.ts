import { confirmedOwner, forgetDrafts, setDraftOwner } from "./draft-owner";

export const DEV_SERVER_PORT = "4321";

export function apiBase(): string {
  if (typeof window === "undefined") return "http://localhost:8585";
  const { protocol, hostname, port, origin } = window.location;
  if (port !== DEV_SERVER_PORT) return origin;
  return `${protocol}//${hostname}:8585`;
}

export function isDaemonURL(url: string): boolean {
  try {
    return new URL(url, window.location.href).origin === apiBase();
  } catch {
    return false;
  }
}

const CSRF_COOKIE = "octopus_csrf";

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = name + "=";
  for (const part of document.cookie.split(";")) {
    const c = part.trim();
    if (c.startsWith(prefix)) return decodeURIComponent(c.slice(prefix.length));
  }
  return null;
}

function csrfToken(): string | null {
  return readCookie(CSRF_COOKIE);
}

export function csrfHeaders(): Record<string, string> {
  const t = csrfToken();
  return t ? { "X-CSRF-Token": t } : {};
}

let refreshPromise: Promise<boolean> | null = null;

const REFRESH_LOCK = "octopus-refresh";
const REFRESHED_KEY = "octopus_refreshed";
const LEASE_KEY = "octopus_refresh_lease";
const FRESH_MS = 5_000;
const LEASE_MS = 8_000;
const LEASE_POLL_MS = 50;

const tabId = Math.random().toString(36).slice(2);

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readJSON<T>(key: string): T | null {
  try {
    const raw = storage()?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJSON(key: string, value: unknown): void {
  try {
    storage()?.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
}

function refreshedByAnotherTab(): boolean {
  const last = readJSON<{ tab: string; at: number }>(REFRESHED_KEY);
  return !!last && last.tab !== tabId && Date.now() - last.at < FRESH_MS;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const RATE_RETRIES = 2;
const RATE_WAIT_MAX_MS = 5_000;

export function retryAfterMs(r: Response): number {
  const s = Number(r.headers.get("Retry-After"));
  return Number.isFinite(s) && s > 0 ? Math.min(s * 1000, RATE_WAIT_MAX_MS) : 1000;
}

export async function fetchPastRateLimit(url: string, init?: RequestInit): Promise<Response> {
  let r = await fetch(url, init);
  for (let i = 0; r.status === 429 && i < RATE_RETRIES; i++) {
    await sleep(retryAfterMs(r));
    r = await fetch(url, init);
  }
  return r;
}

async function withLease<T>(fn: () => Promise<T>): Promise<T> {
  if (!storage()) return fn();
  const deadline = Date.now() + LEASE_MS;
  for (;;) {
    const lease = readJSON<{ tab: string; until: number }>(LEASE_KEY);
    if (!lease || lease.tab === tabId || lease.until < Date.now() || Date.now() > deadline) break;
    await sleep(LEASE_POLL_MS);
  }
  writeJSON(LEASE_KEY, { tab: tabId, until: Date.now() + LEASE_MS });
  try {
    return await fn();
  } finally {
    releaseLease();
  }
}

function releaseLease(): void {
  if (readJSON<{ tab: string }>(LEASE_KEY)?.tab !== tabId) return;
  try {
    storage()?.removeItem(LEASE_KEY);
  } catch {
    return;
  }
}

function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (locks?.request) return locks.request(REFRESH_LOCK, fn) as Promise<T>;
  return withLease(fn);
}

let daemonAway = false;

async function postRefresh(): Promise<boolean> {
  daemonAway = false;
  try {
    const r = await fetchPastRateLimit(`${apiBase()}/auth/refresh`, {
      method: "POST",
      credentials: "include",
    });
    daemonAway = r.status >= 500;
    return r.ok;
  } catch {
    daemonAway = true;
    return false;
  }
}

async function doRefresh(): Promise<boolean> {
  return withRefreshLock(async () => {
    if (refreshedByAnotherTab()) return true;
    const owner = draftOwner();
    const ok = await postRefresh();
    if (ok && owner) setDraftOwner(csrfToken(), owner);
    if (ok) writeJSON(REFRESHED_KEY, { tab: tabId, at: Date.now() });
    return ok;
  });
}

export function isAuthenticated(): boolean {
  return !!csrfToken();
}

export interface AuthConfig {
  dev_mode?: boolean;
  dev_session?: boolean;
  api_key_max_ttl_seconds?: number;
}

let configPromise: Promise<AuthConfig> | null = null;

export function authConfig(): Promise<AuthConfig> {
  configPromise ??= fetch(`${apiBase()}/auth/config`, { credentials: "include" })
    .then((r) => {
      if (r.status >= 500 || r.status === 429) throw new Error(String(r.status));
      return r.ok ? (r.json() as Promise<AuthConfig>) : {};
    })
    .catch(() => {
      configPromise = null;
      return {};
    });
  return configPromise;
}

export function authDisabled(): Promise<boolean> {
  return authConfig().then((cfg) => cfg.dev_mode === true && cfg.dev_session === true);
}

export function loginURL(from: Location = window.location): string {
  return "/login/?next=" + encodeURIComponent(from.pathname + from.search + from.hash);
}

export function requireAuth(): boolean {
  if (isAuthenticated()) return true;
  void authDisabled().then((open) => {
    if (open) return;
    window.location.href = loginURL();
  });
  return false;
}

export async function hasLoginSession(): Promise<boolean> {
  if (!isAuthenticated()) return false;
  return !(await authDisabled());
}

export interface SessionInfo {
  user?: { id?: string; email?: string; name?: string; created_at?: string };
  workspace_id?: string;
  role?: string;
  operator?: boolean;
  api_key_max_ttl_seconds?: number;
  identity_providers?: string[];
  can_create_workspace?: boolean;
  create_workspace_reason?: "" | "reserved" | "cap";
  create_workspace_max?: number;
  workspace_name?: string;
}

let sessionPromise: Promise<SessionInfo | null> | null = null;

export function sessionInfo(): Promise<SessionInfo | null> {
  sessionPromise ??= readSession().catch(() => {
    sessionPromise = null;
    return null;
  });
  return sessionPromise;
}

async function readSession(): Promise<SessionInfo | null> {
  if (!(await hasLoginSession())) {
    if (isAuthenticated() && (await authDisabled())) setDraftOwner(csrfToken(), "local/");
    return null;
  }
  let asked: string | null = null;
  const get = () => {
    asked = csrfToken();
    return fetch(`${apiBase()}/auth/me`, { credentials: "include" });
  };
  let r = await get();
  if (r.status === 401 && isAuthenticated() && (await refreshOnUnauthorized())) r = await get();
  if (r.status >= 500 || r.status === 429) throw new Error(String(r.status));
  if (!r.ok) return null;
  const me = (await r.json()) as SessionInfo;
  if (me.user?.id && asked === csrfToken())
    setDraftOwner(asked, `${me.user.id}/${me.workspace_id ?? ""}`);
  return me;
}

export function draftOwner(): string {
  return confirmedOwner(csrfToken());
}

const OWNER_RETRY_MS = 10_000;
let ownerAsked: { session: string | null; at: number; answer: Promise<void> } | null = null;

export function confirmDraftOwner(): Promise<void> {
  const session = csrfToken();
  if (!session || draftOwner()) return Promise.resolve();
  if (ownerAsked?.session === session && Date.now() - ownerAsked.at < OWNER_RETRY_MS)
    return ownerAsked.answer;
  const answer = sessionInfo().then(async () => {
    if (!draftOwner()) await readSession().catch(() => null);
  });
  ownerAsked = { session, at: Date.now(), answer };
  return answer;
}

export async function logout(): Promise<string> {
  forgetDrafts();
  try {
    const r = await fetch(`${apiBase()}/auth/logout`, {
      method: "POST",
      credentials: "include",
    });
    const body = r.ok ? ((await r.json()) as { logout_url?: unknown }) : {};
    if (typeof body.logout_url === "string") {
      const u = new URL(body.logout_url);
      if (u.protocol === "https:" || u.protocol === "http:") return u.href;
    }
  } catch {
    return "/login/";
  }
  return "/login/";
}

export type SessionCheck = "ok" | "none" | "unknown";

export async function verifySession(): Promise<SessionCheck> {
  if (!isAuthenticated()) return "none";
  const me = () => fetchPastRateLimit(`${apiBase()}/auth/me`, { credentials: "include" });
  try {
    let r = await me();
    if (r.status === 401 && (await refreshOnUnauthorized())) r = await me();
    if (r.ok) return "ok";
    return r.status === 401 ? "none" : "unknown";
  } catch {
    return "unknown";
  }
}

export function dropStaleCSRF(): void {
  document.cookie = `${CSRF_COOKIE}=; Max-Age=0; Path=/`;
}

const BOUNCE_KEY = "octopus_login_bounces";
const BOUNCE_WINDOW_MS = 30_000;
const BOUNCE_MAX = 3;

export function takeLoginBounce(now = Date.now()): boolean {
  let recent: number[] = [];
  try {
    const raw = sessionStorage.getItem(BOUNCE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      recent = parsed.filter(
        (t): t is number => typeof t === "number" && now - t < BOUNCE_WINDOW_MS,
      );
    }
  } catch {
    recent = [];
  }
  if (recent.length >= BOUNCE_MAX) return false;
  try {
    sessionStorage.setItem(BOUNCE_KEY, JSON.stringify([...recent, now]));
  } catch {
    return true;
  }
  return true;
}

export async function refreshOnUnauthorized(): Promise<boolean> {
  refreshPromise ??= doRefresh().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

const SESSION_ENDPOINTS = new Set(["/auth/refresh", "/auth/logout", "/auth/me", "/auth/config"]);

export function isSessionEndpoint(url: string): boolean {
  try {
    return SESSION_ENDPOINTS.has(new URL(url, window.location.href).pathname);
  } catch {
    return false;
  }
}

export async function recoverFromUnauthorized(): Promise<boolean> {
  if (await authDisabled()) return false;
  if (await refreshOnUnauthorized()) return true;
  if (daemonAway) return false;
  if (!window.location.pathname.startsWith("/login")) {
    window.location.href = loginURL();
  }
  return false;
}
