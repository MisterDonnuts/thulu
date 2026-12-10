// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  Collection,
  CollectionCase,
  CollectionDetail,
  EnvRef,
  LibraryCaseRow,
  LibraryResponse,
} from "../../tests-api";
import type * as TestsApi from "../../tests-api";

vi.mock("../../tests-api", async (orig) => ({
  ...(await orig<typeof TestsApi>()),
  listCollections: vi.fn(),
  getCollection: vi.fn(),
  getLibrary: vi.fn(),
  saveCollection: vi.fn(),
  createCollection: vi.fn(),
  runCollection: vi.fn(),
  deleteCollection: vi.fn(),
}));

const api = await import("../../tests-api");
const {
  tab,
  lastBadges,
  sentenceParts,
  nextLine,
  runBlockedWhy,
  hasRuns,
  runningNow,
  orderedCols,
  runBusy,
  prodSafeCount,
  pickSeed,
  draftChangedText,
  NAME_MAX,
  tidyAfterQuestion,
  squareTip,
  nameTaken,
  nameTakenText,
  copyName,
  modeCountsText,
  newBodyText,
  canCreate,
  noEnvsText,
} = await import("./collections");
const { ApiError } = await import("../../api");
const { fieldsOf } = await import("../collections-draft");
const { draftOf, newDraft } = await import("../collections-draft");
const { SLOT } = await import("../../../i18n");
const { parseRoute } = await import("../router");

const staging: EnvRef = { id: "env-stg", label: "Staging", kind: "project", is_production: false };
const prod: EnvRef = { id: "env-prod", label: "Production", kind: "project", is_production: true };
const ok = { allowed: true };

function caseOf(n: number, over: Partial<CollectionCase> = {}): CollectionCase {
  return {
    id: `c${n}`,
    key: `EV-${n}`,
    title: `Case ${n}`,
    feature_id: "f-pay",
    feature_name: "Payments",
    outcome: "pass",
    safe_for_prod: n % 2 === 1,
    state: "library",
    ...over,
  };
}

function col(over: Partial<Collection> = {}): Collection {
  return {
    id: "col-1",
    project_id: "p1",
    name: "Smoke",
    version: 3,
    position: 0,
    mode: "pick",
    trigger: "deploy",
    schedule: "",
    schedule_tz: "",
    schedule_preset: null,
    environment_ids: ["env-stg"],
    environments: [staging],
    on_fail: "task",
    case_ids: ["c1", "c2", "c3"],
    case_count: 3,
    safe_count: 2,
    next_run_at: null,
    deploy_repos: ["web-app"],
    last: [],
    squares: [],
    can: { edit: ok, delete: ok, run: ok },
    ...over,
  };
}

function detailOf(c: Collection, cases: CollectionCase[]): CollectionDetail {
  return { ...c, cases };
}

function row(n: number): LibraryCaseRow {
  return {
    id: `c${n}`,
    key: `EV-${n}`,
    title: `Case ${n}`,
    outcome: null,
    safe_for_prod: true,
    has_take: true,
    history: [],
    envs: [],
    collection_ids: [],
  };
}

const library: LibraryResponse = {
  primary_environment: staging,
  environments: [staging, prod],
  counts: { all: 5, failing: 0, archived: 0 },
  features: [
    {
      id: "f-pay",
      name: "Payments",
      critical: false,
      status: "active",
      passing: 5,
      total: 5,
      cases: [row(1), row(2), row(3), row(4), row(5)],
    },
  ],
  no_feature: [],
};

function makeCtx(
  list: Collection[],
  o: { open?: string; isPerson?: boolean; canWrite?: boolean } = {},
) {
  const ctl = new AbortController();
  const route = parseRoute(
    new URL(`https://x.test/tests/?project=p1&tab=collections${o.open ? `&open=${o.open}` : ""}`),
  );
  const ctx = {
    signal: ctl.signal,
    project: null,
    projectId: "p1",
    route,
    canWrite: o.canWrite ?? true,
    canAdmin: false,
    isPerson: o.isPerson ?? true,
    tz: "UTC",
    go: vi.fn(),
    takeHandoff: vi.fn(() => undefined),
    setTabCount: vi.fn(),
    toast: vi.fn(),
    undoToast: vi.fn(),
    collections: {
      list: vi.fn(() => Promise.resolve(list)),
      invalidate: vi.fn(),
      onChange: vi.fn(),
      setMembership: vi.fn(),
    },
    confirmLeave: vi.fn(() => Promise.resolve(true)),
  };
  return { ctx, ctl };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

async function mountWith(
  c: Collection,
  cases: CollectionCase[],
  o: Parameters<typeof makeCtx>[1] = {},
) {
  vi.mocked(api.listCollections).mockResolvedValue({
    collections: [c],
    environments: [staging, prod],
  });
  vi.mocked(api.getCollection).mockResolvedValue(detailOf(c, cases));
  vi.mocked(api.getLibrary).mockResolvedValue(library);
  const host = document.createElement("div");
  document.body.append(host);
  const { ctx, ctl } = makeCtx([c], { open: c.id, ...o });
  const m = tab.mount(host, ctx as never);
  await flush();
  return { host, ctx, ctl, m };
}

const q = <T extends Element = HTMLElement>(host: Element, sel: string) =>
  host.querySelector<T>(sel);
const pick = (host: Element, tok: string, v: string) =>
  q(host, `[data-tcol-menu="col-1:${tok}"] [data-v="${v}"]`)?.click();

describe("sentenceParts", () => {
  it("puts the tokens in the order the English sentence names them", () => {
    const f = draftOf(col()).cur;
    expect(sentenceParts(f)).toEqual([
      "Runs ",
      "when",
      " on ",
      "where",
      ". If it fails, it ",
      "fail",
      ".",
    ]);
    // A manual collection says what a failure does too: Correr ahora can fail like the others.
    expect(sentenceParts({ ...f, trigger: "manual" })).toEqual([
      "Runs ",
      "when",
      ", when someone clicks Run now, on ",
      "where",
      ". If it fails, it ",
      "fail",
      ".",
    ]);
    expect(sentenceParts({ ...f, trigger: "schedule" }).filter((_, i) => i % 2)).toEqual([
      "when",
      "days",
      "time",
      "where",
      "fail",
    ]);
    expect(
      sentenceParts({ ...f, trigger: "schedule", cron: "30 2 * * 0,6" }).filter((_, i) => i % 2),
    ).toEqual(["when", "cron", "where", "fail"]);
    expect(SLOT).toBeTruthy();
  });
});

const sq = (passed: number, total: number, batch = "b") => ({
  batch_id: batch,
  kind: passed === total ? ("ok" as const) : ("bad" as const),
  passed,
  total,
  at: new Date().toISOString(),
  trigger: "deploy" as const,
  trigger_ref: "",
  task_id: "",
  board_id: "",
  failed_keys: [],
  blocked_keys: [],
});

describe("collection state helpers", () => {
  it("keeps Correr ahora off with a reason when there are no cases or nowhere to run", () => {
    expect(runBlockedWhy(col({ case_count: 0 }))).toBe("The collection has no cases");
    expect(runBlockedWhy(col({ environment_ids: [], environments: [] }))).toBe(
      "Pick where it runs",
    );
    expect(runBlockedWhy(col())).toBe("");
  });

  it("offers Ver corridas only once the collection ran", () => {
    expect(hasRuns(col())).toBe(false);
    expect(hasRuns(col({ last: [{ environment: staging, square: sq(1, 1) }] }))).toBe(true);
  });

  it("knows a batch started here is still running", () => {
    const c = col({ last: [{ environment: staging, square: sq(0, 3, "b7") }] });
    expect(runningNow(c, new Set())).toBe(false);
    expect(runningNow(c, new Set(["b7"]))).toBe(true);
    expect(runningNow(c, new Set(["b8"]))).toBe(false);
  });

  it("keeps Correr ahora off until the batches it queued end", () => {
    const c = col();
    // Queued here, not in the list yet: the batch ids it got back keep the button off.
    expect(runBusy(c, new Set(["b1", "b2"]), ["b1", "b2"])).toBe(true);
    expect(runBusy(c, new Set(), ["b1", "b2"])).toBe(false);
    const listed = col({ squares: [sq(0, 3, "b9")] });
    expect(runBusy(listed, new Set(["b9"]))).toBe(true);
  });

  it("counts production-safe cases of a whole-library collection from the library", () => {
    const envs = [staging, prod];
    const noProd = col({ mode: "all", environment_ids: ["env-stg"], safe_count: 0 });
    // The daemon zeroes safe_count without a production env: wait for the library rows.
    expect(prodSafeCount("all", noProd, envs, null)).toBeNull();
    expect(
      prodSafeCount("all", noProd, envs, [{ safe: true }, { safe: false }, { safe: true }]),
    ).toBe(2);
    const withProd = col({ mode: "all", environment_ids: ["env-prod"], safe_count: 3 });
    expect(prodSafeCount("all", withProd, envs, null)).toBe(3);
  });

  it("starts a pick from what a saved whole-library collection ran", () => {
    expect(pickSeed({ mode: "all", caseIds: [] }, "pick", ["c1", "c2"])).toEqual(["c1", "c2"]);
    // An unsaved pick → all → pick keeps the picks.
    expect(pickSeed({ mode: "all", caseIds: ["c3"] }, "pick", ["c1", "c2"])).toEqual(["c3"]);
    expect(pickSeed({ mode: "pick", caseIds: ["c3"] }, "all", ["c1"])).toEqual(["c3"]);
  });

  it("does not say it keeps running when the collection never ran", () => {
    expect(draftChangedText(col(), 1)).toBe(
      "You changed 1 thing. It keeps running as before until you save.",
    );
    expect(draftChangedText(col({ environment_ids: [] }), 2)).toBe(
      "You changed 2 things. It doesn't run yet; save to keep them.",
    );
  });

  it("caps the name where the daemon does", () => {
    expect(NAME_MAX).toBe(80);
  });

  it("keeps a collection created here on top", () => {
    const a = col({ id: "a" });
    const b = col({ id: "b" });
    const n = col({ id: "n" });
    expect(orderedCols([a, b, n], ["n"]).map((c) => c.id)).toEqual(["n", "a", "b"]);
    expect(orderedCols([a, b], ["gone"]).map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("says Si guardás when picking where for a collection that had nowhere to run", () => {
    const base = col({
      trigger: "schedule",
      schedule: "0 3 * * *",
      schedule_preset: { days: "daily", time: "03:00" },
      environment_ids: [],
      environments: [],
      next_run_at: new Date(2026, 11, 10, 3, 0).toISOString(),
    });
    const f = { ...fieldsOf(base), envIds: ["env-stg"] };
    const now = new Date(2026, 11, 9, 15, 30);
    expect(nextLine(base, f, new Set(["where"]), false, now)).toMatch(/^If you save, next: /);
    const placed = col({ ...base, environment_ids: ["env-stg"], environments: [staging] });
    expect(
      nextLine(placed, { ...f, envIds: ["env-stg", "env-prod"] }, new Set(["where"]), false, now),
    ).toMatch(/^Next: /);
  });
});

describe("sentence and name helpers", () => {
  it("drops the period after a where token that is a question", () => {
    const parts = sentenceParts(draftOf(col({ trigger: "schedule" })).cur);
    const text = (ps: string[], where: string) =>
      ps.map((p, i) => (i % 2 ? (p === "where" ? where : `[${p}]`) : p)).join("");
    expect(text(tidyAfterQuestion(parts, "where", "where?"), "where?")).toBe(
      "Runs [when]: [days] at [time], on where? If it fails, it [fail].",
    );
    expect(tidyAfterQuestion(parts, "where", "Staging")).toEqual(parts);
  });

  it("names the failed and blocked keys in a card square's tooltip, as the Summary does", () => {
    const now = new Date();
    const s = { ...sq(1, 3), at: now.toISOString(), failed_keys: ["EV-5"], blocked_keys: ["EV-7"] };
    expect(squareTip(s, now)).toMatch(/: 1\/3\. EV-5 failed and EV-7 blocked$/);
    expect(squareTip(sq(3, 3), now)).toMatch(/: 3\/3$/);
  });

  it("sees a name another collection has, ignoring case and spacing", () => {
    const list = [col({ id: "a", name: "Smoke" }), col({ id: "b", name: "Nightly" })];
    expect(nameTaken("  smoke ", list)).toBe(true);
    expect(nameTaken("SMOKE", list, "a")).toBe(false);
    expect(nameTaken("Smoke web", list)).toBe(false);
  });

  it("names the collection that already has a name, not what the person typed", () => {
    const list = [col({ id: "a", name: "ZZ A (copy)" }), col({ id: "b", name: "Smoke" })];
    expect(nameTakenText("zz a (COPY)", list, "b")).toBe(
      "This project already has a collection called ZZ A (copy). Pick another name.",
    );
    // A 409 before the list shows the other collection repeats the typed name.
    expect(nameTakenText(" Smoke web ", list)).toContain("called Smoke web.");
  });

  it("says a new draft with nowhere to run will not run, instead of on where?", () => {
    const f = newDraft({ projectId: "p1", name: "x", caseIds: [], envs: [] }).cur;
    expect(newBodyText(f, [], 0)).toBe("It won't run until you pick where. It has 0 cases.");
    const g = newDraft({ projectId: "p1", name: "x", caseIds: ["c1"], envs: [staging] }).cur;
    expect(newBodyText(g, [staging], 1)).toBe(
      "It will run only when someone clicks Run now, on Staging, with 1 case.",
    );
  });

  it("makes no collection under Sin proyecto and says why where has nothing", () => {
    expect(canCreate("p1")).toBe(true);
    expect(canCreate("none")).toBe(false);
    expect(noEnvsText("p1")).toContain("Environments and accounts");
    expect(noEnvsText("none")).toBe("Without a project there are no environments to run on.");
  });

  it("numbers copies instead of repeating a name", () => {
    expect(copyName("Smoke", ["Smoke"])).toBe("Smoke (copy)");
    expect(copyName("Smoke", ["Smoke", "smoke (copy)"])).toBe("Smoke (copy 2)");
    expect(copyName("Smoke", ["Smoke", "Smoke (copy)", "Smoke (copy 2)"])).toBe("Smoke (copy 3)");
    // A copy of a copy counts from the original name.
    expect(copyName("Smoke (copy)", ["Smoke", "Smoke (copy)"])).toBe("Smoke (copy 2)");
    expect(copyName("Smoke (copy 2)", ["Smoke (copy 2)"])).toBe("Smoke (copy)");
    const long = "x".repeat(NAME_MAX);
    const copy = copyName(long, [long]);
    expect(copy.length).toBe(NAME_MAX);
    expect(copy.endsWith(" (copy)")).toBe(true);
  });

  it("says the same cases instead of from 6 to 6", () => {
    expect(modeCountsText(6, 6)).toBe("(the same 6 cases)");
    expect(modeCountsText(1, 1)).toBe("(the same case)");
    expect(modeCountsText(6, 34)).toBe("(from 6 to 34 cases)");
  });
});

describe("lastBadges", () => {
  it("names the env only when the collection runs on more than one", () => {
    const sq = (passed: number, total: number) => ({
      batch_id: "b",
      kind: passed === total ? ("ok" as const) : ("bad" as const),
      passed,
      total,
      at: new Date().toISOString(),
      trigger: "deploy" as const,
      trigger_ref: "",
      task_id: "",
      board_id: "",
      failed_keys: [],
      blocked_keys: [],
    });
    const one = col({ last: [{ environment: staging, square: sq(6, 6) }] });
    expect(lastBadges(one).map((b) => [b.label, b.tone])).toEqual([["6/6", "ok"]]);
    const two = col({
      last: [
        { environment: staging, square: sq(6, 6) },
        { environment: prod, square: sq(3, 4) },
      ],
    });
    expect(lastBadges(two).map((b) => [b.label, b.tone])).toEqual([
      ["Staging 6/6", "ok"],
      ["Prod 3/4", "danger"],
    ]);
    expect(lastBadges(col({ last: [{ environment: staging, square: null }] }))).toEqual([]);
  });
});

describe("Collections tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("opens the card from open= and writes the sentence with its tokens", async () => {
    const { host, ctl } = await mountWith(col(), [caseOf(1), caseOf(2), caseOf(3)]);
    const sent = q(host, ".tcol-sent")?.cloneNode(true) as HTMLElement;
    for (const menu of sent.querySelectorAll("[role=menu]")) menu.remove();
    expect(sent.textContent).toBe(
      "Runs after every deploy on Staging. If it fails, it opens a task to investigate.",
    );
    expect(host.querySelectorAll("[data-tcol-tok]").length).toBeGreaterThanOrEqual(3);
    expect(q(host, ".tcol-card")?.classList.contains("tcol-open")).toBe(true);
    // The closed summary is a shared meta line: the same "·" as the other tabs.
    expect(q(host, ".tcol-sum.tp-meta")).not.toBeNull();
    ctl.abort();
  });

  it("finds a case typed without accents in the picker", async () => {
    const lib = {
      ...library,
      features: [
        {
          ...library.features[0],
          cases: [{ ...row(4), title: "Muestra el título" }, row(5)],
        },
      ],
    };
    const { host, ctl } = await mountWith(col(), [caseOf(1), caseOf(2), caseOf(3)]);
    // The library loads when the picker opens.
    vi.mocked(api.getLibrary).mockResolvedValue(lib);
    q(host, '[data-tcol-pick-open="col-1"]')?.click();
    await flush();
    const input = q<HTMLInputElement>(host, '[data-tcol-pick-q="col-1"]');
    if (!input) throw new Error("no picker search");
    input.value = "titulo";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(q(host, '[data-tcol-pk="col-1:c4"]')).not.toBeNull();
    expect(q(host, '[data-tcol-pk="col-1:c5"]')).toBeNull();
    ctl.abort();
  });

  it("puts a duplicate on top and says so", async () => {
    const c = col();
    const { host, ctl, ctx } = await mountWith(c, [caseOf(1), caseOf(2), caseOf(3)]);
    const copy = col({ id: "col-2", name: "Smoke (copy)" });
    vi.mocked(api.createCollection).mockResolvedValue(copy);
    ctx.collections.list.mockResolvedValue([c, copy]);
    q(host, '[data-tcol-tok="col-1:more"]')?.click();
    q(host, '[data-tcol-menu="col-1:more"] [data-v="duplicate"]')?.click();
    await flush();
    expect(api.createCollection).toHaveBeenCalled();
    expect(ctx.toast).toHaveBeenCalledWith("Created Smoke (copy).", "ok");
    ctl.abort();
  });

  it("names a second copy (copy 2) and brings it into view with the focus on its header", async () => {
    const c = col();
    const first = col({ id: "col-2", name: "Smoke (copy)" });
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [c, first],
      environments: [staging, prod],
    });
    vi.mocked(api.getCollection).mockResolvedValue(detailOf(c, [caseOf(1)]));
    vi.mocked(api.getLibrary).mockResolvedValue(library);
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([c, first], { open: c.id });
    tab.mount(host, ctx as never);
    await flush();
    const copy = col({ id: "col-3", name: "Smoke (copy 2)" });
    vi.mocked(api.createCollection).mockResolvedValue(copy);
    vi.mocked(api.getCollection).mockResolvedValue(detailOf(copy, [caseOf(1)]));
    const scrolled = vi.fn();
    const had = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    // In jsdom every rect is 0: put the card above the sticky bar so it has to scroll.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      top: -400,
      bottom: -360,
    } as DOMRect);
    ctx.collections.list.mockResolvedValue([c, first, copy]);
    q(host, '[data-tcol-tok="col-1:more"]')?.click();
    q(host, '[data-tcol-menu="col-1:more"] [data-v="duplicate"]')?.click();
    await flush();
    expect(vi.mocked(api.createCollection).mock.calls[0][1].name).toBe("Smoke (copy 2)");
    // The list's onChange is mocked: the shell would reload it; do what it does.
    const reload = ctx.collections.onChange.mock.calls[0][0] as () => void;
    reload();
    await flush();
    expect(q(host, ".tcol-card")?.getAttribute("data-tcol-card")).toBe("col-3");
    expect(scrolled).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement?.getAttribute("data-tcol-toggle")).toBe("col-3");
    vi.restoreAllMocks();
    Element.prototype.scrollIntoView = had;
    ctl.abort();
  });

  it("tries the next copy number when the daemon says the name is taken", async () => {
    const c = col();
    const { host, ctl } = await mountWith(c, [caseOf(1)]);
    vi.mocked(api.createCollection)
      .mockRejectedValueOnce(
        new ApiError(409, "taken", { code: "evidence.errors.collection_name_taken" }),
      )
      .mockResolvedValueOnce(col({ id: "col-9", name: "Smoke (copy 2)" }));
    q(host, '[data-tcol-tok="col-1:more"]')?.click();
    q(host, '[data-tcol-menu="col-1:more"] [data-v="duplicate"]')?.click();
    await flush();
    const names = vi.mocked(api.createCollection).mock.calls.map((call) => call[1].name);
    expect(names).toEqual(["Smoke (copy)", "Smoke (copy 2)"]);
    ctl.abort();
  });

  it("refuses a rename onto another collection's name inline, and Enter saves", async () => {
    const c = col();
    const other = col({ id: "col-2", name: "Nightly" });
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [c, other],
      environments: [staging, prod],
    });
    vi.mocked(api.getCollection).mockResolvedValue(detailOf(c, [caseOf(1)]));
    vi.mocked(api.getLibrary).mockResolvedValue(library);
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([c, other], { open: c.id });
    tab.mount(host, ctx as never);
    await flush();
    q(host, '[data-tcol-tok="col-1:more"]')?.click();
    q(host, '[data-tcol-menu="col-1:more"] [data-v="rename"]')?.click();
    const type = (v: string) => {
      const input = q<HTMLInputElement>(host, '[data-tcol-name="col-1"]');
      if (!input) throw new Error("no name field");
      input.value = v;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const enter = () =>
      q(host, '[data-tcol-name="col-1"]')?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    type("nightly");
    enter();
    await flush();
    expect(api.saveCollection).not.toHaveBeenCalled();
    // It names the collection that has the name, as that one writes it.
    expect(q(host, ".field-error")?.textContent).toBe(
      "This project already has a collection called Nightly. Pick another name.",
    );
    expect(document.activeElement?.getAttribute("data-tcol-name")).toBe("col-1");
    // Someone took the name meanwhile: the daemon's 409 shows the same way.
    vi.mocked(api.saveCollection).mockRejectedValueOnce(
      new ApiError(409, "taken", { code: "evidence.errors.collection_name_taken" }),
    );
    type("Smoke web");
    expect(q(host, ".field-error")).toBeNull();
    enter();
    await flush();
    expect(api.saveCollection).toHaveBeenCalledWith("col-1", 3, { name: "Smoke web" });
    expect(q(host, ".field-error")?.textContent).toContain("Smoke web");
    vi.mocked(api.saveCollection).mockResolvedValueOnce({ ...c, name: "Smoke web", version: 4 });
    enter();
    await flush();
    expect(q(host, '[data-tcol-name="col-1"]')).toBeNull();
    expect(q(host, ".tcol-title")?.textContent).toContain("Smoke web");
    ctl.abort();
  });

  it("asks before deleting in the foot, then says so and moves the focus on", async () => {
    const c = col();
    const other = col({ id: "col-2", name: "Nightly" });
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [c, other],
      environments: [staging, prod],
    });
    vi.mocked(api.getCollection).mockResolvedValue(detailOf(c, [caseOf(1)]));
    vi.mocked(api.getLibrary).mockResolvedValue(library);
    vi.mocked(api.deleteCollection).mockResolvedValue(undefined);
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([c, other], { open: c.id });
    const m = tab.mount(host, ctx as never);
    await flush();
    q(host, '[data-tcol-tok="col-1:more"]')?.click();
    q(host, '[data-tcol-menu="col-1:more"] [data-v="delete"]')?.click();
    expect(q(host, ".tcol-del")?.textContent).toContain("Delete the collection Smoke?");
    expect(document.activeElement?.getAttribute("data-tcol-del-cancel")).toBe("col-1");
    expect(api.deleteCollection).not.toHaveBeenCalled();
    // Esc backs out, the focus returns to More.
    expect(m.onEscape?.()).toBe(true);
    expect(q(host, ".tcol-del")).toBeNull();
    expect(document.activeElement?.getAttribute("data-tcol-tok")).toBe("col-1:more");
    q(host, '[data-tcol-tok="col-1:more"]')?.click();
    q(host, '[data-tcol-menu="col-1:more"] [data-v="delete"]')?.click();
    q(host, '[data-tcol-del-ok="col-1"]')?.click();
    await flush();
    expect(api.deleteCollection).toHaveBeenCalledWith("col-1");
    expect(ctx.toast).toHaveBeenCalledWith("Deleted the collection Smoke.", "ok");
    expect(q(host, '[data-tcol-card="col-1"]')).toBeNull();
    expect(document.activeElement?.getAttribute("data-tcol-toggle")).toBe("col-2");
    ctl.abort();
  });

  it("reads a custom cron in words in the sentence and in Keep, as the header does", async () => {
    const c = col({ trigger: "schedule", schedule: "15 4 * * 2,4", schedule_tz: "UTC" });
    const { host, ctl } = await mountWith(c, [caseOf(1)]);
    const sent = q(host, ".tcol-sent")?.cloneNode(true) as HTMLElement;
    for (const menu of sent.querySelectorAll("[role=menu]")) menu.remove();
    expect(sent.textContent).toBe(
      "Runs on a schedule: on Tuesdays and Thursdays at 04:15, on Staging. If it fails, it opens a task to investigate.",
    );
    const keep = q(host, '[data-tcol-menu="col-1:cron"] [data-v="keep"]');
    expect(keep?.textContent).toContain("Keep on Tuesdays and Thursdays at 04:15");
    expect(keep?.textContent).not.toContain("15 4");
    ctl.abort();
  });

  it("backs out of a rename on Esc: the saved name, no error, the focus on the header", async () => {
    const c = col();
    const other = col({ id: "col-2", name: "Nightly" });
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [c, other],
      environments: [staging, prod],
    });
    vi.mocked(api.getCollection).mockResolvedValue(detailOf(c, [caseOf(1)]));
    vi.mocked(api.getLibrary).mockResolvedValue(library);
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([c, other], { open: c.id });
    tab.mount(host, ctx as never);
    await flush();
    const rename = () => {
      q(host, '[data-tcol-tok="col-1:more"]')?.click();
      q(host, '[data-tcol-menu="col-1:more"] [data-v="rename"]')?.click();
    };
    const type = (v: string) => {
      const input = q<HTMLInputElement>(host, '[data-tcol-name="col-1"]');
      if (!input) throw new Error("no name field");
      input.value = v;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const key = (k: string) =>
      q(host, '[data-tcol-name="col-1"]')?.dispatchEvent(
        new KeyboardEvent("keydown", { key: k, bubbles: true }),
      );
    rename();
    type("ZZ temp");
    expect(q(host, ".tcol-title")?.textContent).toContain("Unsaved");
    key("Escape");
    expect(q(host, '[data-tcol-name="col-1"]')).toBeNull();
    expect(q(host, ".tcol-title")?.textContent).toBe("Smoke");
    expect(document.activeElement?.getAttribute("data-tcol-toggle")).toBe("col-1");
    // After a clash, Esc takes the bad name and the error away too.
    rename();
    type("nightly");
    key("Enter");
    await flush();
    expect(q(host, ".field-error")).not.toBeNull();
    key("Escape");
    expect(q(host, ".field-error")).toBeNull();
    expect(q(host, ".tcol-title")?.textContent).toBe("Smoke");
    // Other unsaved edits stay: only the name goes back.
    rename();
    type("Other");
    pick(host, "fail", "warn");
    key("Escape");
    expect(q(host, ".tcol-title")?.textContent).toContain("Smoke");
    expect(q(host, ".tcol-save")?.textContent).toContain("If it fails:");
    expect(q(host, ".tcol-save")?.textContent).not.toContain("Other");
    expect(api.saveCollection).not.toHaveBeenCalled();
    ctl.abort();
  });

  it("shows Si falla on a manual collection too", async () => {
    const { host, ctl } = await mountWith(col({ trigger: "manual" }), [caseOf(1)]);
    expect(q(host, '[data-tcol-tok="col-1:fail"]')).not.toBeNull();
    ctl.abort();
  });

  it("puts the failed keys in the card squares' tooltip", async () => {
    const s = { ...sq(1, 2, "b1"), failed_keys: ["EV-5"] };
    const c = col({ squares: [s], last: [{ environment: staging, square: s }] });
    const { host, ctl } = await mountWith(c, [caseOf(1)], { open: "" });
    expect(host.querySelector(".tcol-strip")?.innerHTML).toContain("1/2. EV-5 failed");
    ctl.abort();
  });

  it("applies a token menu to the draft only and shows the dirty foot", async () => {
    const { host, m, ctl } = await mountWith(col(), [caseOf(1), caseOf(2), caseOf(3)]);
    pick(host, "fail", "warn");
    expect(api.saveCollection).not.toHaveBeenCalled();
    expect(q(host, ".tcol-card")?.classList.contains("tcol-dirty")).toBe(true);
    expect(q(host, ".tcol-title")?.textContent).toContain("Unsaved");
    const foot = q(host, ".tcol-save");
    expect(foot?.textContent).toContain(
      "You changed 1 thing. It keeps running as before until you save.",
    );
    expect(foot?.textContent).toContain("opens a task to investigate");
    expect(foot?.textContent).toContain("only warns in the Summary");
    expect(m.isDirty?.()).toBe(true);
    q(host, "[data-tcol-discard]")?.click();
    expect(m.isDirty?.()).toBe(false);
    expect(q(host, ".tcol-save")).toBeNull();
    ctl.abort();
  });

  it("saves only what changed, with the version", async () => {
    const c = col();
    const { host, ctl, ctx } = await mountWith(c, [caseOf(1), caseOf(2), caseOf(3)]);
    vi.mocked(api.saveCollection).mockResolvedValue({ ...c, version: 4, on_fail: "warn" });
    pick(host, "fail", "warn");
    q(host, "[data-tcol-save]")?.click();
    await flush();
    expect(api.saveCollection).toHaveBeenCalledWith("col-1", 3, { on_fail: "warn" });
    expect(ctx.collections.invalidate).toHaveBeenCalled();
    ctl.abort();
  });

  it("strikes a removed case, offers Volver a poner and counts the members change", async () => {
    const { host, ctl } = await mountWith(col(), [caseOf(1), caseOf(2), caseOf(3)]);
    q(host, '[data-tcol-rm="col-1:c2"]')?.click();
    const struck = q(host, ".tcol-row-rm");
    expect(struck?.textContent).toContain("EV-2");
    expect(struck?.textContent).toContain("Put back");
    expect(q(host, ".tcol-save")?.textContent).toContain("removed 1 (EV-2)");
    q(host, '[data-tcol-back="col-1:c2"]')?.click();
    expect(q(host, ".tcol-row-rm")).toBeNull();
    expect(q(host, ".tcol-save")).toBeNull();
    ctl.abort();
  });

  it("counts the cases safe for production when a production env is picked", async () => {
    const c = col({ environment_ids: ["env-stg", "env-prod"], environments: [staging, prod] });
    const { host, ctl } = await mountWith(c, [caseOf(1), caseOf(2), caseOf(3)]);
    expect(q(host, ".tcol-note")?.textContent).toBe(
      "On Production only the cases safe for production run: 2 of 3.",
    );
    ctl.abort();
  });

  it("marks an archived member as not running and leaves it out of every count", async () => {
    const c = col({
      environment_ids: ["env-stg", "env-prod"],
      environments: [staging, prod],
      case_ids: ["c1", "c2", "c3", "c9"],
    });
    const { host, ctl } = await mountWith(c, [
      caseOf(1),
      caseOf(2),
      caseOf(3),
      caseOf(9, { state: "archived" }),
    ]);
    expect(q(host, ".tcol-count")?.textContent).toBe("3");
    expect(q(host, ".tcol-note")?.textContent).toBe(
      "On Production only the cases safe for production run: 2 of 3.",
    );
    const gone = q(host, ".tcol-row-archived");
    expect(gone?.textContent).toContain("EV-9");
    expect(gone?.textContent).toContain("archived, won't run");
    expect(gone?.textContent).not.toContain("Prod");
    expect(host.querySelectorAll(".tcol-row-archived").length).toBe(1);
    ctl.abort();
  });

  it("marks members as already in and keeps the group box tri-state in the picker", async () => {
    const { host, ctl } = await mountWith(col(), [caseOf(1), caseOf(2), caseOf(3)]);
    q(host, '[data-tcol-pick-open="col-1"]')?.click();
    await flush();
    const inRow = q<HTMLInputElement>(host, '[data-tcol-pk="col-1:c1"]');
    expect(inRow?.disabled).toBe(true);
    expect(inRow?.checked).toBe(true);
    expect(inRow?.closest("label")?.textContent).toContain("already in");
    expect(q(host, ".tcol-pg-note")?.textContent).toBe("3 of 5 already in");
    const c4 = q<HTMLInputElement>(host, '[data-tcol-pk="col-1:c4"]');
    if (!c4) throw new Error("no c4");
    c4.checked = true;
    c4.dispatchEvent(new Event("change", { bubbles: true }));
    const group = q<HTMLInputElement>(host, '[data-tcol-pg="col-1:f-pay"]');
    expect(group?.indeterminate).toBe(true);
    expect(q(host, "[data-tcol-pick-add]")?.textContent).toContain("Add 1 case");
    group?.dispatchEvent(new Event("change", { bubbles: true }));
    expect(q<HTMLInputElement>(host, '[data-tcol-pg="col-1:f-pay"]')?.checked).toBe(true);
    expect(q(host, "[data-tcol-pick-add]")?.textContent).toContain("Add 2 cases");
    q(host, "[data-tcol-pick-add]")?.click();
    expect(host.querySelectorAll(".tcol-row-add").length).toBe(2);
    expect(q(host, ".tcol-save")?.textContent).toContain("added 2 (EV-4, EV-5)");
    ctl.abort();
  });

  it("shows Run now, See runs and More on a clean card, gated by can", async () => {
    const c = col({
      can: { edit: ok, delete: ok, run: { allowed: false, reason: "no_cases" } },
      last: [{ environment: staging, square: sq(3, 3) }],
    });
    const { host, ctl, ctx } = await mountWith(c, [caseOf(1), caseOf(2), caseOf(3)]);
    const run = q<HTMLButtonElement>(host, '[data-tcol-run="col-1"]');
    expect(run?.textContent).toContain("Run now");
    expect(run?.disabled).toBe(true);
    q(host, '[data-tcol-runs="col-1"]')?.click();
    expect(ctx.go).toHaveBeenCalledWith({ tab: "runs", params: { collection_id: "col-1" } });
    expect(q(host, '[data-tcol-tok="col-1:more"]')).not.toBeNull();
    ctl.abort();
  });

  it("locks the tokens when the role cannot edit", async () => {
    const c = col({ can: { edit: { allowed: false, reason: "role" }, delete: ok, run: ok } });
    const { host, ctl } = await mountWith(c, [caseOf(1)], { canWrite: false });
    const toks = [
      ...host.querySelectorAll<HTMLButtonElement>('[data-tcol-tok]:not([data-tcol-tok$=":more"])'),
    ];
    expect(toks.length).toBeGreaterThan(0);
    expect(toks.every((b) => b.disabled)).toBe(true);
    expect(q(host, "[data-tcol-rm]")).toBeNull();
    ctl.abort();
  });
});

describe("new collections", () => {
  it("say what they will do before they exist", async () => {
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [],
      environments: [staging, prod],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([]);
    const m = tab.mount(host, ctx as never);
    await flush();
    q(host, "[data-tcol-new]")?.click();
    const save = q(host, ".tcol-save");
    expect(save?.textContent).toContain("New collection, it doesn't exist yet");
    expect(save?.textContent).toContain(
      "It will run only when someone clicks Run now, on Staging, with 0 cases.",
    );
    expect(q(host, "[data-tcol-save]")?.textContent).toContain("Create collection");
    expect(m.isDirty?.()).toBe(true);
    expect(newDraft({ projectId: "p1", name: "x", caseIds: [], envs: [prod] }).cur.envIds).toEqual([
      "env-prod",
    ]);
    ctl.abort();
    document.body.innerHTML = "";
  });

  it("count the library when set to the whole library", async () => {
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [],
      environments: [staging, prod],
    });
    vi.mocked(api.getLibrary).mockResolvedValue(library);
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([]);
    tab.mount(host, ctx as never);
    await flush();
    q(host, "[data-tcol-new]")?.click();
    q(host, '[data-tcol-menu="new-1:mode"] [data-v="all"]')?.click();
    await flush();
    expect(q(host, ".tcol-sum")?.textContent).toContain("5 cases");
    expect(q(host, ".tcol-right")?.textContent).toContain("no runs");
    expect(q(host, ".tcol-save")?.textContent).toContain("with 5 cases.");
    ctl.abort();
    document.body.innerHTML = "";
  });

  it("are not offered under Sin proyecto, which has no project to own them", async () => {
    vi.mocked(api.listCollections).mockResolvedValue({ collections: [], environments: [] });
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([]);
    ctx.projectId = "none";
    ctx.takeHandoff.mockReturnValue({ caseIds: ["c3"] } as never);
    tab.mount(host, ctx as never);
    await flush();
    expect(q(host, "[data-tcol-new]")).toBeNull();
    expect(q(host, "[data-tcol-name]")).toBeNull();
    expect(q(host, ".tcol-intro-text")?.textContent).toContain(
      "New ones are created inside a project",
    );
    expect(host.textContent).toContain("No collections without a project");
    ctl.abort();
    document.body.innerHTML = "";
  });

  it("from the library's picks get the focus in their name field", async () => {
    vi.mocked(api.listCollections).mockResolvedValue({
      collections: [],
      environments: [staging, prod],
    });
    vi.mocked(api.getLibrary).mockResolvedValue(library);
    const host = document.createElement("div");
    document.body.append(host);
    const { ctx, ctl } = makeCtx([]);
    ctx.takeHandoff.mockReturnValue({ caseIds: ["c3", "c5"] } as never);
    tab.mount(host, ctx as never);
    await flush();
    expect(document.activeElement?.getAttribute("data-tcol-name")).toBe("new-1");
    ctl.abort();
    document.body.innerHTML = "";
  });
});
