import { navigate } from "astro:transitions/client";

type Start = (signal: AbortSignal) => void | Promise<void>;

const starts = new Map<string, Start[]>();
const started = new WeakMap<HTMLElement, Set<Start>>();
let current: AbortController | null = null;

function normalize(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

async function run(fn: Start, signal: AbortSignal): Promise<void> {
  try {
    await fn(signal);
  } catch (err) {
    if (!signal.aborted) console.error(err);
  }
}

function start(): void {
  const fns = starts.get(normalize(window.location.pathname));
  if (!fns) return;
  let done = started.get(document.body);
  if (!done) {
    done = new Set();
    started.set(document.body, done);
    current?.abort();
    current = new AbortController();
  }
  const signal = current?.signal;
  if (!signal) return;
  for (const fn of fns) {
    if (done.has(fn)) continue;
    done.add(fn);
    void run(fn, signal);
  }
}

let lastHash = "";
let shown = "";
let shownEntry: number | undefined;
let homeEntry: number | undefined;

const entryIndex = (state: unknown) => (state as { index?: number } | null)?.index;

function noteShown(): void {
  lastHash = window.location.hash;
  shown = window.location.href;
  shownEntry = entryIndex(history.state);
  homeEntry = shownEntry;
}

export function shownURL(): string {
  return shown;
}

const withoutHash = (url: string) => url.split("#", 1)[0];
const withoutQuery = (url: string) => url.split(/[?#]/, 1)[0];

interface Hold {
  dirty: () => boolean;
  ask: () => Promise<boolean>;
}

let hold: Hold | null = null;
let asking = false;
let released = false;
let wayHome: { steps: number; toward: number } | null = null;
let passed: unknown = null;

export function holdBack(
  dirty: () => boolean,
  ask: () => Promise<boolean>,
  signal: AbortSignal = pageSignal(),
): void {
  const mine: Hold = { dirty, ask };
  hold = mine;
  signal.addEventListener("abort", () => hold === mine && (hold = null), { once: true });
}

function step(by: number): void {
  wayHome = { steps: (wayHome?.steps ?? 0) + by, toward: Math.sign(by) };
  history.go(by);
}

async function askToLeave(steps: number): Promise<void> {
  const asked = hold;
  if (asking || !asked) return;
  asking = true;
  try {
    if (!(await asked.ask()) || hold !== asked) return;
    released = true;
    history.go(-steps);
  } finally {
    asking = false;
  }
}

const toAnotherPage = () => withoutHash(shown) !== withoutHash(window.location.href);

function mustHold(index: number | undefined): boolean {
  if (released || index === undefined || !toAnotherPage()) return false;
  return homeEntry !== undefined && homeEntry !== index && hold?.dirty() === true;
}

function holdRouter(): void {
  document.addEventListener("astro:before-preparation", (e) => {
    const state: unknown = history.state;
    if (e.navigationType !== "traverse" || state === passed) return;
    const index = entryIndex(state);
    if (index === undefined) return;
    if (!wayHome && index !== shownEntry && !mustHold(index)) return;
    e.stopImmediatePropagation();
    e.loader = () =>
      new Promise((done) => {
        const drop = () => {
          e.preventDefault();
          done();
        };
        if (e.signal.aborted) drop();
        else e.signal.addEventListener("abort", drop, { once: true });
      });
  });
}

function heldBack(state: unknown): boolean {
  const index = entryIndex(state);
  if (wayHome) {
    if (window.location.href !== shown) {
      const away = homeEntry === undefined || index === undefined ? 0 : homeEntry - index;
      step(away || wayHome.toward);
      return true;
    }
    const { steps } = wayHome;
    wayHome = null;
    void askToLeave(steps);
    return true;
  }
  if (index !== shownEntry && mustHold(index)) {
    step((homeEntry ?? 0) - (index ?? 0));
    return true;
  }
  if (toAnotherPage()) released = false;
  return false;
}

function bridgeHashChange(): void {
  noteShown();
  window.addEventListener(
    "hashchange",
    (ev) => {
      if (toAnotherPage() || withoutQuery(ev.oldURL) !== withoutQuery(ev.newURL))
        ev.stopImmediatePropagation();
      else noteShown();
    },
    true,
  );
  window.addEventListener(
    "popstate",
    (ev) => {
      if (ev.state === null) return;
      if (heldBack(ev.state)) {
        ev.stopImmediatePropagation();
        return;
      }
      if (shownEntry !== undefined && entryIndex(ev.state) === shownEntry) {
        ev.stopImmediatePropagation();
        noteShown();
        window.dispatchEvent(new PopStateEvent("popstate"));
      } else if (withoutHash(shown) === withoutHash(window.location.href)) {
        noteShown();
      } else {
        shownEntry = entryIndex(ev.state);
        passed = ev.state;
      }
    },
    true,
  );
  window.addEventListener("popstate", (ev) => {
    if (ev.state !== null || history.state === null || toAnotherPage()) return;
    const oldURL = new URL(window.location.href);
    oldURL.hash = lastHash;
    noteShown();
    if (window.location.href === oldURL.href) return;
    window.dispatchEvent(
      new HashChangeEvent("hashchange", { oldURL: oldURL.href, newURL: window.location.href }),
    );
  });
  document.addEventListener("astro:page-load", noteShown);
}

let routerPage = "";

if (typeof document !== "undefined") {
  routerPage = withoutHash(window.location.href);
  document.addEventListener("astro:page-load", () => {
    routerPage = withoutHash(window.location.href);
  });
  bridgeHashChange();
  holdRouter();
  document.addEventListener("astro:page-load", start);
  document.addEventListener("astro:before-swap", () => {
    current?.abort();
    current = null;
  });
}

export function replaceURL(url: string | URL): void {
  // eslint-disable-next-line no-restricted-syntax -- the helper itself
  history.replaceState(history.state, "", url);
  noteShown();
}

export function pushURL(url: string | URL): void {
  history.pushState(history.state, "", url);
  noteShown();
}

export function goToHash(hash: string): Promise<void> {
  if (withoutHash(window.location.href) === routerPage) return navigate(hash);
  pushURL(hash);
  return Promise.resolve();
}

export function onPage(path: string, fn: Start): void {
  const key = normalize(path);
  starts.set(key, [...(starts.get(key) ?? []), fn]);
  start();
}

export function pageSignal(): AbortSignal {
  return current?.signal ?? new AbortController().signal;
}

export function every(ms: number, fn: () => void, signal: AbortSignal): void {
  if (signal.aborted) return;
  const id = window.setInterval(fn, ms);
  signal.addEventListener("abort", () => window.clearInterval(id), { once: true });
}

export interface Turn {
  signal: AbortSignal;
  stale: () => boolean;
}

export function latest(page: AbortSignal = pageSignal()): () => Turn {
  let last: AbortController | null = null;
  page.addEventListener("abort", () => last?.abort(), { once: true });
  return () => {
    last?.abort();
    const mine = new AbortController();
    if (page.aborted) mine.abort();
    last = mine;
    return { signal: mine.signal, stale: () => mine.signal.aborted };
  };
}
