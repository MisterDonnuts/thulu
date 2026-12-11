import { navigate } from "astro:transitions/client";
import { t } from "../../i18n";
import { api, ApiError } from "../api";
import { roleWithin } from "../api-keys";
import { authDisabled, requireAuth, sessionInfo } from "../auth";
import { browserTimeZone } from "../evidence-view";
import { initKeyboard } from "../keyboard";
import { topModal } from "../modal";
import { replaceURL } from "../page";
import {
  caseListed,
  getCasePage,
  getProjects,
  listCollections,
  listEnvironments,
  setMembership,
  type ProjectEntry,
  type ProjectsResponse,
} from "../tests-api";
import { isConfirmOpen, confirmDialog } from "../ui/confirm";
import { setCount } from "../ui/count";
import { esc } from "../ui/dom";
import { emptyStateHTML } from "../ui/empty";
import { crumbsHTML, pageHeadHTML, type Crumb } from "../ui/page-head";
import { bindTabs, tabsHTML } from "../ui/tabs";
import { makeToast, type ToastLink } from "../ui/toast";
import { createCollectionsStore } from "./collections-store";
import type { Handoff, Mounted, TabDef, TestsCtx, ViewDef } from "./context";
import {
  TAB_ORDER,
  canonicalURL,
  isLibraryKey,
  legacyRedirect,
  parseRoute,
  routeURL,
  type RouteChange,
  type TabId,
  type TestsRoute,
} from "./router";
import { errorText, loadErrorHTML, loadingHTML, projectMissingHTML } from "./view-state";
import { mountProjects } from "./views/projects";

type Modules<T> = Record<string, T | undefined>;

// With `import: "view"` the production build refuses a module without that export
// (views/projects.ts has none), so the glob loads whole modules and picks the export here.
const tabModules = import.meta.glob<{ tab?: TabDef }>(["./tabs/*.ts", "!./tabs/*.test.ts"], {
  eager: true,
});
const viewModules = import.meta.glob<{ view?: ViewDef }>(["./views/*.ts", "!./views/*.test.ts"], {
  eager: true,
});

export function exportOf<K extends string, T>(
  mods: Record<string, Partial<Record<K, T>>>,
  name: K,
): Modules<T> {
  return Object.fromEntries(Object.entries(mods).map(([path, mod]) => [path, mod[name]]));
}

export function registryOf<T extends { id: string }>(mods: Modules<T>): Map<string, T> {
  const out = new Map<string, T>();
  for (const [path, mod] of Object.entries(mods)) {
    if (!mod || path.endsWith(".test.ts")) continue;
    out.set(mod.id, mod);
  }
  return out;
}

export const TABS = registryOf(exportOf(tabModules, "tab"));
export const VIEWS = registryOf(exportOf(viewModules, "view"));

export const UNDO_MS = 6000;

function eitherSignal(a: AbortSignal, b?: AbortSignal): AbortSignal {
  if (!b) return a;
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  for (const s of [a, b]) {
    if (s.aborted) stop();
    else s.addEventListener("abort", stop, { once: true });
  }
  return ctl.signal;
}

export function testsToasts(signal: AbortSignal): Pick<TestsCtx, "toast" | "undoToast"> {
  const plain = makeToast(4000);
  const undoable = makeToast(UNDO_MS);
  return {
    toast: (msg, kind = "info", link) => plain(msg, kind, link ? 6000 : 4000, link ?? null),
    undoToast: (msg, undo, dismiss) =>
      undoable(msg, "ok", UNDO_MS, null, {
        label: t("tests.common.undo"),
        signal: eitherSignal(signal, dismiss),
        run: () => {
          undo().catch((err: unknown) => plain(errorText(err), "err"));
        },
      }),
  };
}

// The label of each tab, as a table of literal keys (the i18n guard reads them).
const TAB_LABEL: Record<TabId, () => string> = {
  summary: () => t("tests.shell.tabs.summary"),
  library: () => t("tests.shell.tabs.library"),
  collections: () => t("tests.shell.tabs.collections"),
  review: () => t("tests.shell.tabs.review"),
  runs: () => t("tests.shell.tabs.runs"),
  envs: () => t("tests.shell.tabs.envs"),
};

export function tabLabel(id: TabId): string {
  return TAB_LABEL[id]();
}

export function projectName(p: ProjectEntry | null, id: string): string {
  if (p) return p.name;
  return id === "none" ? t("tests.shell.no_project") : id;
}

export function projectSubHTML(p: ProjectEntry | null): string {
  if (!p) return "";
  const parts = [t("tests.shell.tasks_with_tests", { count: p.tasks_with_tests })];
  if (p.shared.length) {
    const first = p.shared[0];
    const rest = p.shared.slice(1);
    parts.push(
      rest.length
        ? t("tests.shell.shares_more", {
            count: first.tasks,
            name: first.name,
            more: rest
              .map((s) => t("tests.shell.shares_extra", { count: s.tasks, name: s.name }))
              .join(", "),
          })
        : t("tests.shell.shares", { count: first.tasks, name: first.name }),
    );
  }
  return `<span class="tp-meta tp-head-sub">${parts.map((s) => `<span>${esc(s)}</span>`).join("")}</span>`;
}

export function crumbsFor(r: TestsRoute, name: string, viewLabel = ""): Crumb[] {
  const root: Crumb = { label: t("tests.shell.title"), href: routeURL({ project: "" }) };
  if (!r.project) return [];
  const proj: Crumb = { label: name, href: routeURL({ project: r.project }) };
  if (r.view === "case" || r.view === "new") {
    return [
      root,
      proj,
      { label: tabLabel("library"), href: routeURL({ project: r.project, tab: "library" }) },
      { label: viewLabel || (r.view === "new" ? t("tests.shell.new_case") : r.caseRef) },
    ];
  }
  if (r.tab === "summary") return [root, { label: name }];
  return [root, proj, { label: tabLabel(r.tab) }];
}

type Unassigned = ProjectsResponse["unassigned"];

export function tabCounts(
  p: ProjectEntry | null,
  none: Unassigned | null = null,
): Partial<Record<TabId, number>> {
  if (p) {
    return { library: p.library_cases, collections: p.collections, review: p.candidates_pending };
  }
  return none ? { library: none.library_cases, collections: none.collections } : {};
}

export function projectHeadHTML(
  r: TestsRoute,
  p: ProjectEntry | null,
  none: Unassigned | null = null,
): string {
  const name = projectName(p, r.project);
  const unassigned = r.project === "none" ? none : null;
  const counts = tabCounts(p, unassigned);
  const sub =
    projectSubHTML(p) ||
    (r.project === "none"
      ? `<span class="tp-meta tp-head-sub"><span>${esc(t("tests.projects.no_project_line"))}</span></span>`
      : "");
  const head = pageHeadHTML({
    title: name,
    subHTML: sub || undefined,
    crumbs: crumbsFor(r, name),
    crumbsLabel: t("tests.shell.crumbs"),
  });
  const tabs = tabsHTML({
    items: TAB_ORDER.map((id) => ({ id, label: tabLabel(id), count: counts[id] })),
    active: r.tab,
    label: t("tests.shell.tabs_label"),
    idPrefix: "tp-",
    id: "tp-tabs",
  });
  return head + tabs;
}

export function showZeroCounts(root: ParentNode, counts: Partial<Record<TabId, number>>): void {
  for (const [id, n] of Object.entries(counts)) {
    if (n !== 0) continue;
    const el = root.querySelector<HTMLElement>(`#tp-tab-${id}-count`);
    if (el) el.hidden = false;
  }
}

// On a phone the strip scrolls sideways: bring the active tab into view by scrolling the strip
// only (scrollIntoView would also move the page when the head is above the fold).
export function revealActiveTab(list: HTMLElement): void {
  const on = list.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!on || list.scrollWidth <= list.clientWidth) return;
  const a = on.getBoundingClientRect();
  const b = list.getBoundingClientRect();
  if (a.left >= b.left && a.right <= b.right) return;
  list.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
}

export function goMode(sameMount: boolean, replace: boolean | undefined): "replace" | "push" {
  if (replace === true) return "replace";
  if (replace === false) return "push";
  return sameMount ? "replace" : "push";
}

export function viewHeadHTML(r: TestsRoute, p: ProjectEntry | null, viewLabel = ""): string {
  return crumbsHTML(crumbsFor(r, projectName(p, r.project), viewLabel), {
    label: t("tests.shell.crumbs"),
    id: "tp-crumbs",
  });
}

export type ProjectGate = "ok" | "missing" | "probe";
export function projectGate(
  r: TestsRoute,
  listed: boolean,
  known: "ok" | "missing" | undefined,
): ProjectGate {
  if (!r.project || r.project === "none" || r.view === "case" || listed) return "ok";
  return known ?? "probe";
}

export function projectKnown(list: ReadonlyArray<{ id: string }> | null, id: string): boolean {
  return (list ?? []).some((p) => p.id === id);
}

export function missingHeadHTML(): string {
  return pageHeadHTML({
    title: t("tests.shell.title"),
    crumbs: [{ label: t("tests.shell.title"), href: routeURL({ project: "" }) }],
    crumbsLabel: t("tests.shell.crumbs"),
  });
}

export function landingHeadHTML(): string {
  return pageHeadHTML({ title: t("tests.shell.title"), subtitle: t("tests.projects.sub") });
}

function mountKey(r: TestsRoute): string {
  if (!r.project) return "landing";
  if (r.view === "case") return `${r.project}|case|${r.caseRef}`;
  if (r.view === "new") return `${r.project}|new|${r.recordingId}`;
  return `${r.project}|tab|${r.tab}`;
}

const STALE_MS = 30_000;

let projectsCache: ProjectsResponse | null = null;
let pendingHandoff: Handoff = {};

function anchorOf(e: MouseEvent): HTMLAnchorElement | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return null;
  const a = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
  if (!a || a.target === "_blank" || a.hasAttribute("download")) return null;
  return a;
}

export function startTestsPage(signal: AbortSignal): void {
  requireAuth();
  const mainEl = document.getElementById("tp-main");
  const headEl = document.getElementById("tp-head");
  const hostEl = document.getElementById("tp-view");
  if (!mainEl || !headEl || !hostEl) return;
  const main: HTMLElement = mainEl;
  const head: HTMLElement = headEl;
  const host: HTMLElement = hostEl;
  const toasts = testsToasts(signal);
  const tz = browserTimeZone();

  let route = parseRoute(location);
  let mounted: Mounted | null = null;
  let landing: ReturnType<typeof mountProjects> | null = null;
  let mountCtl: AbortController | null = null;
  let current = "";
  let leaving = false;
  let hiddenAt = 0;
  const session = { canWrite: true, canAdmin: true, isPerson: true };
  let projects: ProjectsResponse | null = projectsCache;
  const handoff: Handoff = pendingHandoff;
  pendingHandoff = {};

  const storeFor = (projectId: string) =>
    createCollectionsStore({
      load: () => listCollections(projectId, tz).then((r) => r.collections),
      setMembership,
    });
  let collections = storeFor(route.project);
  let storeProject = route.project;

  const entry = (): ProjectEntry | null =>
    projects?.projects.find((p) => p.id === route.project) ?? null;

  const probed = new Map<string, "ok" | "missing">();
  const gate = (): ProjectGate => projectGate(route, entry() !== null, probed.get(route.project));

  async function probeProject(id: string): Promise<void> {
    try {
      const list = await api.get<Array<{ id: string }> | null>("/projects");
      probed.set(id, projectKnown(list, id) ? "ok" : "missing");
    } catch {
      probed.set(id, "ok");
    }
  }

  const isDirty = (): boolean => mounted?.isDirty?.() ?? false;

  async function confirmLeave(): Promise<boolean> {
    if (!isDirty()) return true;
    return confirmDialog({
      title: t("tests.shell.leave.title"),
      message: t("tests.shell.leave.message"),
      confirmLabel: t("tests.shell.leave.confirm"),
      danger: true,
    });
  }

  function go(r: RouteChange, o: { replace?: boolean; handoff?: Handoff } = {}): void {
    const view = r.view ?? (r.tab !== undefined ? "" : route.view);
    const next: RouteChange & { project: string } = {
      ...r,
      project: r.project ?? route.project,
      view,
      tab: r.tab ?? (view === "" ? route.tab : undefined),
    };
    const url = routeURL(next);
    void (async () => {
      const sameMount = mountKey(parseRoute(new URL(url, location.origin))) === current;
      if (!sameMount && !(await confirmLeave())) return;
      if (o.handoff) pendingHandoff = o.handoff;
      if (goMode(sameMount, o.replace) === "replace") {
        replaceURL(url);
        route = parseRoute(location);
        if (o.handoff) Object.assign(handoff, pendingHandoff);
        pendingHandoff = {};
        render();
        return;
      }
      leaving = true;
      void navigate(url);
    })();
  }

  function ctxFor(signal: AbortSignal): TestsCtx {
    return {
      signal,
      get project() {
        return entry();
      },
      get projectId() {
        return route.project;
      },
      get route() {
        return route;
      },
      get canWrite() {
        return session.canWrite;
      },
      get canAdmin() {
        return session.canAdmin;
      },
      get isPerson() {
        return session.isPerson;
      },
      tz,
      go,
      takeHandoff(k) {
        const v = handoff[k];
        handoff[k] = undefined;
        return v;
      },
      setTabCount,
      refreshCounts,
      toast: toasts.toast,
      undoToast: toasts.undoToast,
      get collections() {
        return collections;
      },
      confirmLeave,
    };
  }

  function setTabCount(tab: TabId, n: number | null): void {
    const el = document.getElementById(`tp-tab-${tab}-count`);
    if (!el) return;
    if (n === null) el.hidden = true;
    else setCount(el, n, { pill: true });
  }

  function refreshCounts(): void {
    void loadProjects()
      .then(() => {
        if (!signal.aborted) paintHead();
      })
      .catch(() => undefined);
  }

  function paintHead(): void {
    const r = route;
    const p = entry();
    let html: string;
    if (!r.project) html = landingHeadHTML();
    else if (gate() === "missing") html = missingHeadHTML();
    else if (r.view) html = viewHeadHTML(r, p, viewLabel);
    else html = projectHeadHTML(r, p, projects?.unassigned ?? null);
    if (head.dataset.sig === html) return;
    head.innerHTML = html;
    head.dataset.sig = html;
    const list = head.querySelector<HTMLElement>("#tp-tabs");
    if (list) {
      if (r.project && !r.view) {
        showZeroCounts(
          list,
          tabCounts(p, r.project === "none" ? (projects?.unassigned ?? null) : null),
        );
      }
      bindTabs(list, {
        signal,
        onChange: (id) => go({ tab: id as TabId, view: "" }),
      });
      revealActiveTab(list);
    }
  }

  let viewLabel = "";
  main.addEventListener(
    "tp:view-label",
    (e) => {
      viewLabel = String((e as CustomEvent<unknown>).detail ?? "");
      paintHead();
    },
    { signal },
  );

  function unmount(): void {
    mounted?.destroy();
    mounted = null;
    landing = null;
    mountCtl?.abort();
    mountCtl = null;
    document.body.classList.remove("tp-has-bar");
    document.body.style.removeProperty("--tp-bar-lift");
  }

  function render(): void {
    const key = mountKey(route);
    if (storeProject !== route.project) {
      collections = storeFor(route.project);
      storeProject = route.project;
    }
    if (key !== current) viewLabel = "";
    paintHead();
    if (key === current && mounted) {
      mounted.onRoute?.(route);
      return;
    }
    unmount();
    current = key;
    mountCtl = new AbortController();
    signal.addEventListener("abort", () => mountCtl?.abort(), { once: true });
    const ctx = ctxFor(mountCtl.signal);
    main.style.setProperty("--page-max", "1240px");
    host.innerHTML = "";
    if (!route.project) {
      landing = mountProjects(host, ctx, () => projects);
      mounted = landing;
      return;
    }
    const g = gate();
    if (g === "missing") {
      host.innerHTML = projectMissingHTML();
      mounted = { destroy: () => undefined };
      return;
    }
    if (g === "probe") {
      host.innerHTML = loadingHTML("rows");
      mounted = { destroy: () => undefined };
      const ctl = mountCtl;
      void probeProject(route.project).then(() => {
        if (ctl.signal.aborted) return;
        current = "";
        render();
      });
      return;
    }
    if (route.view) {
      const v = VIEWS.get(route.view);
      if (v?.wide) main.style.setProperty("--page-max", "none");
      mounted = v ? v.mount(host, ctx) : missing();
      return;
    }
    const tab = TABS.get(route.tab);
    mounted = tab ? tab.mount(host, ctx) : missing();
  }

  function missing(): Mounted {
    host.innerHTML = emptyStateHTML({ size: "block", title: t("tests.shell.tab_missing") });
    return { destroy: () => undefined };
  }

  async function loadProjects(): Promise<void> {
    const res = await getProjects();
    projects = res;
    projectsCache = res;
  }

  async function settleLegacy(): Promise<void> {
    const legacy = legacyRedirect(location);
    if (!legacy) {
      const want = canonicalURL(route);
      const have = location.pathname + location.search + location.hash;
      if (route.project && want !== have) replaceURL(want);
      return;
    }
    if ("url" in legacy) {
      replaceURL(legacy.url);
      return;
    }
    if ("envId" in legacy) {
      const res = await listEnvironments().catch(() => null);
      const env = res?.environments.find((e) => e.id === legacy.envId);
      const project = env ? env.project_id || "none" : "";
      const params =
        legacy.tab === "envs" ? { env: legacy.envId } : { environment_id: legacy.envId };
      replaceURL(project ? routeURL({ project, tab: legacy.tab, params }) : routeURL({ project }));
      return;
    }
    let lookupErr: unknown = null;
    const listed = isLibraryKey(legacy.caseRef) ? await caseListed(legacy.caseRef) : true;
    const page = listed
      ? await getCasePage(legacy.caseRef).catch((err: unknown) => {
          lookupErr = err;
          return null;
        })
      : null;
    if (!page) {
      const gone = !listed || (lookupErr instanceof ApiError && lookupErr.status === 404);
      toasts.toast(
        gone ? t("tests.case.missing_anywhere", { key: legacy.caseRef }) : errorText(lookupErr),
        gone ? "warn" : "err",
      );
    }
    replaceURL(
      page
        ? routeURL({
            project: page.case.project_id || "none",
            view: "case",
            caseRef: legacy.caseRef,
            runId: legacy.runId,
          })
        : routeURL({ project: "" }),
    );
  }

  async function loadSession(): Promise<void> {
    const [me, open] = await Promise.all([sessionInfo(), authDisabled().catch(() => false)]);
    const role = me?.role;
    session.canWrite = roleWithin("developer", role);
    session.canAdmin = roleWithin("admin", role);
    session.isPerson = Boolean(me?.user?.id) || open;
  }

  async function boot(): Promise<void> {
    if (!projects) host.innerHTML = loadingHTML(route.project ? "rows" : "cards");
    try {
      await Promise.all([
        settleLegacy(),
        loadSession(),
        projects ? Promise.resolve() : loadProjects(),
      ]);
    } catch (err) {
      head.innerHTML = landingHeadHTML();
      host.innerHTML = loadErrorHTML(err, "data-tp-retry");
      return;
    }
    if (signal.aborted) return;
    route = parseRoute(location);
    render();
    if (projectsCache === projects && projects) {
      loadProjects()
        .then(() => {
          if (signal.aborted) return;
          paintHead();
          landing?.refreshProjects();
        })
        .catch(() => undefined);
    }
  }

  host.addEventListener(
    "click",
    (e) => {
      if ((e.target as HTMLElement).closest("[data-tp-retry]")) void boot();
    },
    { signal },
  );

  window.addEventListener(
    "hashchange",
    (e) => {
      const next = parseRoute(location);
      if (mountKey(next) === current) {
        route = next;
        render();
        return;
      }
      void confirmLeave().then((ok) => {
        if (!ok) {
          replaceURL(e.oldURL);
          return;
        }
        route = next;
        render();
      });
    },
    { signal },
  );

  main.addEventListener(
    "click",
    (e) => {
      const a = anchorOf(e);
      if (!a || !isDirty()) return;
      e.preventDefault();
      void confirmLeave().then((ok) => {
        if (!ok) return;
        leaving = true;
        void navigate(a.href);
      });
    },
    { signal, capture: true },
  );
  document.addEventListener(
    "astro:before-preparation",
    (e) => {
      if (leaving || !isDirty()) return;
      const to = (e as Event & { to?: URL }).to;
      e.preventDefault();
      void confirmLeave().then((ok) => {
        if (!ok || !to) return;
        leaving = true;
        void navigate(to.href);
      });
    },
    { signal },
  );
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (isDirty()) e.preventDefault();
    },
    { signal },
  );

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (!hiddenAt || Date.now() - hiddenAt < STALE_MS) return;
      hiddenAt = 0;
      collections.invalidate();
      void loadProjects()
        .then(() => !signal.aborted && paintHead())
        .catch(() => undefined);
      mounted?.refresh?.();
    },
    { signal },
  );

  const blocked = (): boolean => Boolean(topModal()) || isConfirmOpen();
  const plainKey = (e: KeyboardEvent): boolean => !e.metaKey && !e.ctrlKey && !e.altKey;
  initKeyboard({
    rawKey: (e) => {
      const el = e.target as HTMLInputElement | null;
      if (el?.tagName !== "INPUT" || el.type !== "checkbox") return false;
      if (!plainKey(e) || blocked() || e.key === "Escape" || e.key === " ") return false;
      return mounted?.onKey?.(e) ?? false;
    },
    onEscape: [() => (blocked() ? false : (mounted?.onEscape?.() ?? false))],
    onKey: (e) => (blocked() ? false : (mounted?.onKey?.(e) ?? false)),
    onSearch: () => {
      if (blocked()) return;
      const input = host.querySelector<HTMLInputElement>("[data-tp-search]");
      input?.focus();
      input?.select();
    },
    onNew: () => {
      if (blocked() || !session.canWrite || !route.project || route.view === "new") return;
      go({ view: "new" });
    },
  });

  signal.addEventListener("abort", unmount, { once: true });
  void boot();
}

export type { ToastLink };
