
import { streaming } from "../../lib/requests.js";

export { sameValue } from "../../lib/same-value.js";

const inflight = new WeakMap();
const httpErrors = new WeakMap();
const writes = new WeakMap();
const requested = new WeakMap();

const ALERT =
  "[role=alert],[role=status],[aria-live]:not([aria-live=off]),.toast,.alert,.error,.invalid-feedback,.help-block,.notification,.snackbar";

const api = (r) => {
  if (!["fetch", "xhr", "document"].includes(r.resourceType()) || streaming(r)) return false;
  try {
    return r.frame() === r.frame().page().mainFrame();
  } catch {
    return false;
  }
};

export function trackRequests(page) {
  if (inflight.has(page)) return;
  const set = new Set();
  inflight.set(page, set);
  const errs = [];
  httpErrors.set(page, errs);
  const asked = [];
  requested.set(page, asked);
  page.on("request", (r) => {
    if (!api(r)) return;
    set.add(r);
    asked.push(Date.now());
    if (asked.length > 50) asked.shift();
  });
  for (const ev of ["requestfinished", "requestfailed"]) page.on(ev, (r) => set.delete(r));
  const wrote = [];
  writes.set(page, wrote);
  page.on("response", async (res) => {
    const r = res.request();
    if (!api(r)) return;
    if (res.status() < 400) {
      if (!["GET", "HEAD", "OPTIONS"].includes(r.method())) {
        wrote.push(Date.now());
        if (wrote.length > 50) wrote.shift();
      }
      return;
    }
    let body = "";
    try { body = (await res.text()).replace(/\s+/g, " ").slice(0, 200); } catch { }
    let path = res.url();
    try { path = new URL(path).pathname; } catch { }
    errs.push({ t: Date.now(), status: res.status(), method: r.method(), path, body });
    if (errs.length > 50) errs.shift();
  });
}

export function wroteSince(page, since) {
  return (writes.get(page) || []).some((at) => at >= since);
}

export function requestedSince(page, since) {
  return (requested.get(page) || []).some((at) => at >= since);
}

export function refusedSince(page, since) {
  return (httpErrors.get(page) || []).filter((e) => e.t >= since).slice(0, 4).map(({ t: _t, ...e }) => e);
}

export async function settle(page) {
  trackRequests(page);
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  const set = inflight.get(page);
  const until = Date.now() + 6000;
  let quietSince = Date.now();
  while (Date.now() < until) {
    if (set.size) quietSince = Date.now();
    else if (Date.now() - quietSince >= 400) break;
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => new Promise((resolve) => {
    let timer;
    const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 300); });
    function done() { obs.disconnect(); resolve(); }
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    timer = setTimeout(done, 300);
    setTimeout(done, 3000);
  })).catch(() => {});
  const busyUntil = Date.now() + BUSY_MAX_MS;
  let waited = false;
  while (Date.now() < busyUntil && (await page.evaluate(busy, "count").catch(() => 0)) > 0) {
    waited = true;
    await page.waitForTimeout(250);
  }
  if (waited) await page.waitForTimeout(300);
}

const BUSY_MAX_MS = 12000;

function busy(mode) {
  const SEL = '[aria-busy="true"],[role="progressbar"]:not([aria-valuenow]),[class*="spinner"],[class*="loader"],' +
    '[class*="loading"],[id*="loading"],[id*="spinner"],[id*="loader"]';
  const TEXT = /^(loading|cargando|carregando|chargement|please wait|espere|aguarde)\b[.…\s]*$/i;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const found = [...document.querySelectorAll(SEL)].filter(shown);
  const walk = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(), i = 0; n && i < 3000; n = walk.nextNode(), i++) {
    if (TEXT.test(n.textContent.trim()) && n.parentElement && shown(n.parentElement)) found.push(n.parentElement);
  }
  if (mode === "mark") {
    for (const el of document.querySelectorAll("[data-thulu-busy]")) el.removeAttribute("data-thulu-busy");
    for (const el of found) el.setAttribute("data-thulu-busy", "");
    return found.length;
  }
  return found.filter((el) => !el.hasAttribute("data-thulu-busy")).length;
}

export async function watchMessages(page) {
  await page.evaluate(busy, "mark").catch(() => {});
  await page.evaluate((ALERT) => {
    window.__thuluSeen = [];
    window.__thuluMoved = 0;
    window.__thuluBefore = [...document.querySelectorAll(ALERT)].filter((el) => el.checkVisibility())
      .map((el) => String(el.innerText ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    window.__thuluObs?.disconnect();
    const o = new MutationObserver((ms) => {
      for (const m of ms) {
        const own = (n) => n?.nodeType === 1 && /^OCTOPUS-/.test(n.tagName);
        const mine = m.target.nodeType === 1 && m.target.closest?.("octopus-cinema, octopus-annotation");
        const overlays = m.type === "childList" && [...m.addedNodes, ...m.removedNodes].every(own);
        if (!mine && !overlays && !(m.type === "attributes" && m.attributeName.startsWith("data-thulu-"))) window.__thuluMoved++;
        if (m.type === "attributes") continue;
        const nodes = m.type === "characterData" ? [m.target] : [...m.addedNodes];
        for (const n of nodes) {
          const el = n.nodeType === 1 ? n : n.parentElement;
          const host = el?.closest?.(ALERT);
          if (!host) continue;
          const text = String(host.innerText ?? host.textContent ?? "").replace(/\s+/g, " ").trim();
          const loud = host.matches("[role=alert],[aria-live=assertive],.error,.invalid-feedback,.alert-danger");
          if (text && text.length <= 200) window.__thuluSeen.push({ text, loud });
        }
      }
    });
    o.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    window.__thuluObs = o;
  }, ALERT).catch(() => {});
}

export async function readMessages(page) {
  const seen = await page.evaluate((ALERT) => {
    window.__thuluObs?.disconnect();
    const caught = window.__thuluSeen || [];
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
    };
    const now = [...document.querySelectorAll(ALERT)].filter(visible)
      .map((el) => String(el.innerText ?? "").replace(/\s+/g, " ").trim())
      .filter((s) => s && s.length <= 200);
    const invalid = [...document.querySelectorAll("input,select,textarea")]
      .filter((el) => visible(el) && (el.getAttribute("aria-invalid") === "true" || (el.validationMessage && el.matches(":invalid") && el.value !== "")))
      .map((el) => {
        const name = el.labels?.[0]?.innerText?.trim() || el.getAttribute("aria-label") || el.name || el.placeholder || el.type;
        return `field "${String(name).replace(/\s+/g, " ").slice(0, 60)}" is invalid${el.validationMessage ? `: ${el.validationMessage}` : ""}`; // i18n-ignore text the executor reads
      });
    const before = new Set(window.__thuluBefore || []);
    return [...caught.filter((m) => m.loud || !before.has(m.text)).map((m) => m.text), ...now.filter((m) => !before.has(m))]
      .concat(invalid);
  }, ALERT).catch(() => []);
  return [...new Set(seen)].slice(0, 4);
}

export async function domMoved(page) {
  return page.evaluate(() => (typeof window.__thuluMoved === "number" ? window.__thuluMoved > 0 : null)).catch(() => null);
}

export async function fieldValue(page, selector) {
  try {
    return await page.locator(selector).first().inputValue({ timeout: 2000 });
  } catch {
    return null;
  }
}
