
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_ENTRIES = 500;

const logs = new WeakMap();

const STREAM = /(?:^|[/?&=._-])(?:event-stream|sse|socket(?:\.io)?|websocket|longpoll|poll|polling|live)(?=$|[/?&=._-])/i;

export function streaming(r) {
  if (["eventsource", "websocket"].includes(r.resourceType())) return true;
  try {
    const u = new URL(r.url());
    return STREAM.test(`${u.pathname}${u.search}`);
  } catch {
    return false;
  }
}

const NUMERIC = /^\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_HEX = /^[0-9a-f]{16,}$/i;

export function normalizePath(pathname) {
  const segs = String(pathname || "/").split("/");
  return segs.map((s) => (NUMERIC.test(s) || UUID.test(s) || LONG_HEX.test(s) ? ":id" : s)).join("/") || "/";
}

function graphqlOps(postData) {
  let body;
  try {
    body = JSON.parse(postData);
  } catch {
    return null;
  }
  const list = Array.isArray(body) ? body : [body];
  if (!list.length || !list.every((b) => b && typeof b === "object")) return null;
  if (!list.some((b) => typeof b.query === "string" || b.extensions?.persistedQuery)) return null;
  const ops = [];
  for (const b of list) {
    if (typeof b.query !== "string") {
      ops.push({ write: true, op: typeof b.operationName === "string" ? b.operationName : undefined });
      continue;
    }
    const m = /^\s*(?:#[^\n]*\n\s*)*(query|mutation|subscription)?\s*([A-Za-z_][A-Za-z0-9_]*)?/.exec(b.query);
    const type = m?.[1] || "query";
    const name = (typeof b.operationName === "string" && b.operationName) || m?.[2] || undefined;
    ops.push({ write: type === "mutation", op: name });
  }
  return ops;
}

export function classify(method, _url, postData) {
  const m = String(method || "").toUpperCase();
  if (!WRITE_METHODS.has(m)) return { write: false };
  if (m === "POST" && postData) {
    const ops = graphqlOps(postData);
    if (ops) {
      const writes = ops.filter((o) => o.write);
      if (!writes.length) return { write: false };
      return { write: true, ...(writes[0].op ? { op: writes[0].op } : {}) };
    }
  }
  return { write: true };
}

class RequestLog {
  entries = [];
  opened;

  record(req) {
    let u;
    try {
      u = new URL(req.url());
    } catch {
      return;
    }
    if (!["http:", "https:"].includes(u.protocol)) return;
    const method = req.method().toUpperCase();
    if (!WRITE_METHODS.has(method)) return;
    let postData = null;
    try {
      postData = req.postData();
    } catch {}
    const c = classify(method, u.toString(), postData);
    if (!c.write) return;
    if (this.entries.length >= MAX_ENTRIES) return;
    this.entries.push({ t: Date.now(), method, origin: u.origin, host: u.host, path: normalizePath(u.pathname),
      ...(c.op ? { op: c.op } : {}) });
  }

  writes({ origins = [], since = 0 } = {}) {
    const allowed = new Set();
    for (const o of origins) {
      if (!o) continue;
      try {
        const u = new URL(o.includes("://") ? o : `http://${o}`);
        allowed.add(u.host.toLowerCase());
      } catch {}
    }
    const grouped = new Map();
    for (const e of this.entries) {
      if (e.t < since) continue;
      if (!allowed.has(e.host.toLowerCase())) continue;
      const key = `${e.method} ${e.path} ${e.op ?? ""}`;
      const g = grouped.get(key);
      if (g) g.count += 1;
      else grouped.set(key, { method: e.method, path: e.path, count: 1, ...(e.op ? { op: e.op } : {}) });
    }
    return [...grouped.values()];
  }
}

export function requestsFor(page) {
  let log = logs.get(page);
  if (!log) {
    log = new RequestLog();
    logs.set(page, log);
    page.on("request", (req) => {
      log.record(req);
      if (req.isNavigationRequest?.() && req.frame() === page.mainFrame()) {
        let first = req;
        while (first.redirectedFrom()) first = first.redirectedFrom();
        log.opened = first.url();
      }
    });
  }
  return log;
}

const touchedContexts = new WeakSet();

export async function watchTouches(page) {
  const context = page.context();
  if (touchedContexts.has(context)) return;
  touchedContexts.add(context);
  await context.addInitScript(() => {
    const mark = () => { window.__thuluTouched = true; };
    addEventListener("pointerdown", mark, true);
    addEventListener("keydown", mark, true);
  });
}

export async function openedUrl(page) {
  const here = page.url();
  const opened = logs.get(page)?.opened;
  if (!opened || opened === here) return here;
  try {
    if (new URL(opened).origin !== new URL(here).origin) return here;
  } catch {
    return here;
  }
  const touched = await page.evaluate(() => Boolean(window.__thuluTouched)).catch(() => true);
  return touched ? here : opened;
}

export function describeWrites(writes) {
  return writes.map((w) => `${w.method} ${w.path}${w.op ? ` (${w.op})` : ""}${w.count > 1 ? ` ×${w.count}` : ""}`).join(", ");
}
