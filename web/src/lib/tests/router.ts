// Every /tests/ URL is built and read here. No DOM and no imports: the tasks page imports
// routeURL() for its links into Pruebas.

export type TabId = "summary" | "library" | "collections" | "review" | "runs" | "envs";
export const TAB_ORDER: TabId[] = ["summary", "library", "collections", "review", "runs", "envs"];

export type ViewId = "" | "case" | "new";

export interface TestsRoute {
  project: string; // "" = landing; "none" = cases without a project
  tab: TabId; // default "summary"; omitted from the URL when summary
  view: ViewId; // from the hash
  caseRef: string; // EV-14 (key or id)
  runId: string;
  recordingId: string; // #new:<id>
  params: URLSearchParams; // the tab's params, plus from_task/from_tc/feature for #new
}

// A route change may give its params as a plain object: { from_task: id, from_tc: id }.
export type ParamsInit = URLSearchParams | Record<string, string | null | undefined>;
export type RouteChange = Partial<Omit<TestsRoute, "params">> & { params?: ParamsInit };

export const TESTS_PATH = "/tests/";

// Each tab reads only its own params; a tab change drops the others.
export const TAB_PARAMS: Record<TabId, readonly string[]> = {
  summary: [],
  library: ["filter", "q"],
  collections: ["open"],
  review: ["candidate"],
  runs: ["where", "collection_id", "environment_id"],
  envs: ["env"],
};
export const NEW_PARAMS: readonly string[] = ["from_task", "from_tc", "feature"];

const CASO = "#caso-";
const NEW = "#new";

export function isTabId(s: string | null | undefined): s is TabId {
  return !!s && (TAB_ORDER as string[]).includes(s);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// Same format as caseHash() / parseCaseHash() in lib/evidence-view.ts (router.test.ts checks it).
export function caseHash(key: string, runId = ""): string {
  return `#case-${encodeURIComponent(key)}${runId ? `/${encodeURIComponent(runId)}` : ""}`;
}

// A library key ("EV-14"): letters, a dash, digits. Ids and provisional keys ("D-3fa2") are not.
const LIBRARY_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

export function isLibraryKey(ref: string): boolean {
  return LIBRARY_KEY.test(ref);
}

// Library keys are upper case by construction, so a hand-typed "#case-ev-2" means EV-2. Anything
// else (an id, a provisional key) is kept as written.
export function normalizeCaseRef(ref: string): string {
  return isLibraryKey(ref) ? ref.toUpperCase() : ref;
}

export function parseCaseHash(hash: string): { key: string; runId: string } | null {
  if (!hash.startsWith("#case-")) return null;
  const rest = hash.slice("#case-".length);
  const slash = rest.indexOf("/");
  const key = normalizeCaseRef(decode(slash < 0 ? rest : rest.slice(0, slash)));
  if (!key) return null;
  return { key, runId: slash < 0 ? "" : decode(rest.slice(slash + 1)) };
}

// #caso-KEY is what investigation tasks carried before they wrote #case-; read it as the same.
function caseFromHash(hash: string): { key: string; runId: string } | null {
  const h = hash.startsWith(CASO) ? `#case-${hash.slice(CASO.length)}` : hash;
  return parseCaseHash(h);
}

function newFromHash(hash: string): { recordingId: string } | null {
  if (hash === NEW) return { recordingId: "" };
  if (hash.startsWith(`${NEW}:`)) return { recordingId: decode(hash.slice(NEW.length + 1)) };
  return null;
}

export function parseRoute(loc: Pick<Location, "search" | "hash">): TestsRoute {
  const q = new URLSearchParams(loc.search);
  const project = q.get("project") ?? "";
  const tabParam = q.get("tab");
  const tab: TabId = isTabId(tabParam) ? tabParam : "summary";
  const params = new URLSearchParams(q);
  params.delete("project");
  params.delete("tab");
  const route: TestsRoute = {
    project,
    tab,
    view: "",
    caseRef: "",
    runId: "",
    recordingId: "",
    params,
  };
  const c = caseFromHash(loc.hash);
  if (c) return { ...route, view: "case", caseRef: c.key, runId: c.runId };
  const n = newFromHash(loc.hash);
  if (n) return { ...route, view: "new", recordingId: n.recordingId };
  return route;
}

function paramsOf(init: ParamsInit | undefined): URLSearchParams {
  if (!init) return new URLSearchParams();
  if (init instanceof URLSearchParams) return init;
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(init)) if (v !== undefined && v !== null) p.set(k, v);
  return p;
}

function routeHash(r: RouteChange): string {
  if (r.view === "case" && r.caseRef) return caseHash(r.caseRef, r.runId ?? "");
  if (r.view === "new") return r.recordingId ? `${NEW}:${encodeURIComponent(r.recordingId)}` : NEW;
  return "";
}

// "/tests/?project=p1&tab=library&filter=failing#case-EV-14". The case page ignores the tab, and
// Nuevo caso keeps only its own params.
export function routeURL(r: RouteChange & { project: string }): string {
  if (!r.project) return TESTS_PATH;
  const out = new URLSearchParams();
  out.set("project", r.project);
  const given = paramsOf(r.params);
  let keep: readonly string[] = [];
  if (r.view === "new") keep = NEW_PARAMS;
  else if (r.view !== "case") {
    const tab = r.tab ?? "summary";
    if (tab !== "summary") out.set("tab", tab);
    keep = TAB_PARAMS[tab];
  }
  for (const k of keep) {
    const v = given.get(k);
    if (v) out.set(k, v);
  }
  return `${TESTS_PATH}?${out.toString()}${routeHash(r)}`;
}

// The URL a route canonically has; the shell replaces the address when it differs (a #caso- link,
// params of another tab).
export function canonicalURL(r: TestsRoute): string {
  return routeURL(r);
}

export type LegacyTarget =
  | { url: string }
  // An environment link: the shell looks up its project, then opens that tab with env= or
  // environment_id=.
  | { envId: string; tab: "envs" | "runs" }
  // A case link without a project: the shell asks the case page for its project.
  | { caseRef: string; runId: string };

// Old Evidence filters that only the cases tab had; seeing one without project= means an old link.
const OLD_CASE_FILTERS = ["project_id", "status", "tag", "priority", "include_unassigned"];
const OLD_TABS = new Set(["cases", "runs", "environments", "tasks"]);

// Applied once on load: maps an Evidence URL (or a /qa/ one forwarded here) onto the new shape.
// null means the URL is already current.
export function legacyRedirect(loc: Pick<Location, "search" | "hash">): LegacyTarget | null {
  const q = new URLSearchParams(loc.search);
  const current = q.get("project") ?? "";
  const project = current !== "" ? current : (q.get("project_id") ?? "");
  const oldTab = q.get("tab") ?? "";
  const legacy =
    (oldTab !== "" && OLD_TABS.has(oldTab) && !(oldTab === "runs" && current)) ||
    (!current && OLD_CASE_FILTERS.some((k) => q.has(k)));

  const c = caseFromHash(loc.hash);
  if (c) {
    if (!project) return { caseRef: c.key, runId: c.runId };
    if (!current || legacy || loc.hash.startsWith(CASO))
      return { url: routeURL({ project, view: "case", caseRef: c.key, runId: c.runId }) };
    return null;
  }
  if (!legacy) return null;

  const env = q.get("env") ?? q.get("environment_id") ?? "";
  switch (oldTab) {
    case "environments":
      if (env) return { envId: env, tab: "envs" };
      return { url: routeURL({ project, tab: "envs" }) };
    case "runs":
      if (env && !project) return { envId: env, tab: "runs" };
      return {
        url: routeURL({ project, tab: "runs", params: env ? { environment_id: env } : {} }),
      };
    case "tasks":
      return { url: routeURL({ project }) };
    default:
      return { url: routeURL({ project, tab: "library" }) };
  }
}
