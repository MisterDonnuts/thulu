// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CandidateDetailResponse,
  CandidateGroup,
  CandidateRow,
  CandidatesResponse,
  Collection,
} from "../../tests-api";
import type * as TestsApi from "../../tests-api";

vi.mock("../../tests-api", async (orig) => ({
  ...(await orig<typeof TestsApi>()),
  listCandidates: vi.fn(),
  getCandidate: vi.fn(),
  decideCandidate: vi.fn(),
  decideCandidates: vi.fn(),
  undoCandidates: vi.fn(),
  listFeatures: vi.fn(),
  listCollections: vi.fn(),
}));

const api = await import("../../tests-api");
const review = await import("./review");
const {
  tab,
  keyAction,
  rowsOf,
  bulkCounts,
  bulkSummaryParts,
  bulkToastText,
  footActions,
  decisionMessage,
  reasonText,
  candidateSteps,
  timeSteps,
  stepHint,
  undoErrorText,
  taskRunVideo,
  whereText,
  projectEnvs,
  layoutFor,
  suggestionBadge,
} = review;
const { parseRoute } = await import("../router");
const { ApiError } = await import("../../api");
const { parseChapters } = await import("../../evidence-view");

function cand(id: string, over: Partial<CandidateRow> = {}): CandidateRow {
  return {
    id,
    task_id: "t1",
    test_case_id: `tc-${id}`,
    test_case_key: `TC-${id}`,
    title: `Candidate ${id}`,
    suggestion: "add",
    merge_into: null,
    pair_of: "",
    pair: null,
    pair_keys: null,
    main_result: "pass",
    main_passed: 3,
    main_total: 3,
    main_runs: [],
    recommended: true,
    state: "pending",
    result_case: null,
    expires_at: "2027-01-01T00:00:00Z",
    ...over,
  };
}

function group(key: string, candidates: CandidateRow[]): CandidateGroup {
  return {
    task: { id: `task-${key}`, board_id: "b1", key, title: `Task ${key}`, merged_at: null },
    candidates,
  };
}

const merge = cand("m", {
  suggestion: "merge",
  merge_into: { id: "case-14", key: "EV-14", title: "Login", collections: [] },
});
const pairA = cand("p1", {
  suggestion: "add_merged",
  pair: ["p1", "p2"],
  pair_keys: ["TC-p1", "TC-p2"],
});
const pairB = cand("p2", { suggestion: "add_merged", pair_of: "p1" });
const blocked = cand("b", { suggestion: "blocked", recommended: false, main_result: "not_run" });
const discard = cand("d", { suggestion: "discard", recommended: false });

const groups = [
  group("SHOP-1", [cand("a"), merge]),
  group("SHOP-2", [pairA, pairB, blocked, discard]),
];

function detailOf(c: CandidateRow): CandidateDetailResponse {
  return {
    candidate: {
      ...c,
      reason: { code: "main_passed", args: { passed: 3, total: 3 } },
      proposal: {
        feature_id: "",
        feature_name: "",
        collection_ids: [],
        prod_safe: false,
        prod_safe_reason: { code: "not_verified", args: {} },
      },
      similar: null,
    },
    page: null,
    steps_text: null,
  };
}

function makeCtx(o: { candidate?: string; isPerson?: boolean } = {}) {
  const ctl = new AbortController();
  const search = `?project=p1&tab=review${o.candidate ? `&candidate=${o.candidate}` : ""}`;
  return {
    ctl,
    ctx: {
      signal: ctl.signal,
      project: null,
      projectId: "p1",
      route: parseRoute({ search, hash: "" }),
      canWrite: true,
      canAdmin: false,
      isPerson: o.isPerson ?? true,
      tz: "UTC",
      go: vi.fn(),
      takeHandoff: vi.fn(() => undefined),
      setTabCount: vi.fn(),
      refreshCounts: vi.fn(),
      toast: vi.fn(),
      undoToast: vi.fn<(msg: string, undo: () => Promise<void>) => void>(),
      collections: {
        list: vi.fn(() => Promise.resolve([])),
        invalidate: vi.fn(),
        onChange: vi.fn(),
        setMembership: vi.fn(),
      },
      confirmLeave: vi.fn(() => Promise.resolve(true)),
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

async function mountReview(
  o: Parameters<typeof makeCtx>[0] = {},
  g: CandidateGroup[] = groups,
  decided: CandidateGroup[] = [],
  collections: Collection[] = [],
) {
  const pending: CandidatesResponse = {
    groups: g,
    counts: { pending: 6, recommended: 4, tasks: 2 },
  };
  vi.mocked(api.listCandidates).mockImplementation((_p, state) =>
    Promise.resolve(
      state === "decided"
        ? { groups: decided, counts: { pending: 0, recommended: 0, tasks: 0 } }
        : pending,
    ),
  );
  vi.mocked(api.listCollections).mockResolvedValue({
    collections,
    environments: [
      { id: "e1", label: "E2E example", kind: "project", is_production: false },
      { id: "e2", label: "E2E prod", kind: "project", is_production: true },
    ],
  });
  vi.mocked(api.getCandidate).mockImplementation((id) => {
    const row = g.flatMap((x) => x.candidates).find((c) => c.id === id);
    return Promise.resolve(detailOf(row ?? cand(id)));
  });
  vi.mocked(api.listFeatures).mockResolvedValue({ features: [] });
  const host = document.createElement("div");
  document.body.append(host);
  const { ctx, ctl } = makeCtx(o);
  const m = tab.mount(host, ctx as never);
  await flush();
  return { host, ctx, ctl, m };
}

const q = <T extends Element = HTMLElement>(host: Element, sel: string) =>
  host.querySelector<T>(sel);
const key = (k: string, target: EventTarget | null = null) => ({ key: k, target }) as KeyboardEvent;

describe("review helpers", () => {
  it("groups by task and nests the pair secondary in its primary", () => {
    const got = rowsOf(groups);
    expect(got.map((g) => g.group.task.key)).toEqual(["SHOP-1", "SHOP-2"]);
    expect(got[1].rows.map((r) => r.id)).toEqual(["p1", "b", "d"]);
  });

  it("paints the merge badge in the blue of the merge band", () => {
    expect(suggestionBadge(merge)).toContain("badge-primary");
    expect(suggestionBadge(merge)).not.toContain("badge-accent");
  });

  it("writes the Si aprobás summary from the picks", () => {
    const picks = [cand("a"), cand("c"), merge, blocked, discard];
    expect(bulkCounts(picks)).toEqual({ added: 3, merged: 1, blocked: 1 });
    expect(bulkSummaryParts(picks)).toEqual([
      "3 go in as new",
      "1 merges into its similar case",
      "1 without a recording stays out",
    ]);
    expect(bulkToastText({ added: 2, merged: 1, discarded: 0, skipped: 1 })).toBe(
      "2 went into the library, 1 was merged, and 1 without a recording was left for later.",
    );
    expect(bulkToastText({ added: 0, merged: 0, discarded: 0, skipped: 0 })).toBe(
      "Nothing changed.",
    );
  });

  it("offers the actions of each suggestion with one primary", () => {
    const labels = (c: CandidateRow) =>
      footActions(c).map((a) => `${a.label}${a.primary ? "*" : ""}`);
    expect(labels(cand("a"))).toEqual(["Discard", "Approve*"]);
    expect(labels(merge)).toEqual(["Discard", "Add as a new case", "Merge into EV-14*"]);
    expect(labels(pairA)).toEqual(["Discard", "Add both separately", "Add merged*"]);
    expect(labels(discard)).toEqual(["Approve anyway", "Discard*"]);
    expect(labels(blocked)).toEqual(["Discard", "Record with the agent*"]);
  });

  it("maps keys to actions and ignores typing and modifiers", () => {
    expect(keyAction(key("a"))).toBe("approve");
    expect(keyAction(key("D"))).toBe("discard");
    expect(keyAction(key("ArrowDown"))).toBe("next");
    expect(keyAction(key("k"))).toBe("prev");
    expect(keyAction(key("x"))).toBe("pick");
    expect(keyAction({ key: "a", metaKey: true })).toBeNull();
    const input = document.createElement("input");
    expect(keyAction(key("a", input))).toBeNull();
    const box = document.createElement("input");
    box.type = "checkbox";
    expect(keyAction(key("a", box))).toBe("approve");
    expect(keyAction(key("a", document.createElement("textarea")))).toBeNull();
    // A menu item has focus: its letters belong to the menu.
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const item = document.createElement("button");
    menu.append(item);
    expect(keyAction(key("a", item))).toBeNull();
    expect(keyAction(key("x", item))).toBeNull();
  });

  it("lays out by the tab's width, which the sidebar narrows", () => {
    // 1440 px window with the sidebar open: list and detail side by side.
    expect(layoutFor(1140)).toEqual({ narrow: false, stack: false });
    // 1200 px with the sidebar: both columns, the video above the steps.
    expect(layoutFor(900)).toEqual({ narrow: false, stack: true });
    // 901 or 1024 px with the sidebar: the list or the detail.
    expect(layoutFor(600)).toEqual({ narrow: true, stack: false });
    expect(layoutFor(724)).toEqual({ narrow: true, stack: false });
    expect(layoutFor(390)).toEqual({ narrow: true, stack: true });
  });

  it("says why an undo failed in a sentence, not the daemon's clause", () => {
    expect(undoErrorText(api.ERR.candidateUndoStale, "this decision can no longer be undone")).toBe(
      "It can no longer be undone: the decision is more than 24 hours old, or its case ran or was recorded again.",
    );
    expect(undoErrorText("x", "the case is gone.")).toBe("Couldn't undo it: the case is gone.");
    expect(undoErrorText(undefined, undefined)).toBe("Couldn't undo it.");
  });

  it("turns the decision code into the toast", () => {
    const res = {
      candidate: { ...cand("a"), state: "approved" as const },
      case: { id: "case-31", key: "EV-31", title: "x" },
      message: { code: "approved", args: { key: "EV-31" } },
      next_id: null,
      dropped_checks: [],
    };
    expect(decisionMessage(res as never, "approve", cand("a"))).toBe(
      "Went into the library as EV-31.",
    );
    expect(
      decisionMessage(
        { ...res, message: { code: "merged", args: { key: "EV-14" } } },
        "merge",
        merge,
      ),
    ).toBe("Merged into EV-14: EV-14 keeps the new recording.");
  });
});

describe("Por revisar tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("lists rows by task and offers the recommended pick", async () => {
    const { host, ctl } = await mountReview();
    expect(
      [...host.querySelectorAll("[data-trv-open]")].map((b) => b.getAttribute("data-trv-open")),
    ).toEqual(["a", "m", "p1", "b", "d"]);
    q(host, "[data-trv-rec]")?.click();
    const picked = [...host.querySelectorAll<HTMLInputElement>("[data-trv-pick]")]
      .filter((b) => b.checked)
      .map((b) => b.getAttribute("data-trv-pick"));
    expect(picked).toEqual(["a", "m", "p1"]);
    expect(q(host, ".trv-sum")?.textContent).toContain("2 go in as new");
    expect(q(host, ".trv-sum")?.textContent).toContain("1 merges into its similar case");
    ctl.abort();
  });

  it("decides, moves to next_id and toasts the message with undo", async () => {
    const { host, ctx, ctl } = await mountReview();
    vi.mocked(api.decideCandidate).mockResolvedValue({
      candidate: { ...cand("a"), state: "approved" },
      case: { id: "case-31", key: "EV-31", title: "x" },
      message: { code: "approved", args: { key: "EV-31" } },
      next_id: "p1",
      dropped_checks: [],
    } as never);
    vi.mocked(api.undoCandidates).mockResolvedValue({ results: [{ id: "a", ok: true }] });
    q(host, '[data-trv-act="approve"]')?.click();
    await flush();
    expect(api.decideCandidate).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ action: "approve" }),
    );
    expect(ctx.go).toHaveBeenCalledWith(
      { tab: "review", params: { candidate: "p1" } },
      { replace: true },
    );
    expect(q(host, ".trv-row-cur [data-trv-open]")?.getAttribute("data-trv-open")).toBe("p1");
    expect(ctx.undoToast).toHaveBeenCalledWith(
      "Went into the library as EV-31.",
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(ctx.collections.invalidate).toHaveBeenCalled();
    // A candidate entered the library: the shell reads the tab counts again (Biblioteca 4 → 5).
    expect(ctx.refreshCounts).toHaveBeenCalledTimes(1);
    const undo = vi.mocked(ctx.undoToast).mock.calls[0][1];
    await undo();
    expect(api.undoCandidates).toHaveBeenCalledWith(["a"]);
    expect(ctx.refreshCounts).toHaveBeenCalledTimes(2);
    ctl.abort();
  });

  it("lifts the toasts above the detail's foot while it shows", async () => {
    const { ctl, m } = await mountReview();
    expect(document.body.classList.contains("trv-has-foot")).toBe(true);
    m.destroy();
    expect(document.body.classList.contains("trv-has-foot")).toBe(false);
    ctl.abort();
  });

  it("does not approve with A when the primary records with the agent", async () => {
    const { m, ctl } = await mountReview({ candidate: "b" });
    expect(m.onKey?.(key("a"))).toBe(false);
    expect(api.decideCandidate).not.toHaveBeenCalled();
    ctl.abort();
  });

  it("shows the detail alone on a phone when candidate= is set", async () => {
    const withC = await mountReview({ candidate: "m" });
    expect(q(withC.host, ".trv-w")?.classList.contains("trv-det")).toBe(true);
    expect(q(withC.host, ".trv-title")?.textContent).toBe("Candidate m");
    withC.ctl.abort();
    const without = await mountReview();
    expect(q(without.host, ".trv-w")?.classList.contains("trv-det")).toBe(false);
    without.ctl.abort();
  });

  it("disables decisions for a session that is not a person", async () => {
    const { host, m, ctl } = await mountReview({ isPerson: false });
    expect(host.textContent).toContain("Only a signed-in person can do this.");
    const acts = [...host.querySelectorAll<HTMLButtonElement>("[data-trv-act]")];
    expect(acts.length).toBeGreaterThan(0);
    expect(acts.every((b) => b.disabled)).toBe(true);
    expect(m.onKey?.(key("d"))).toBe(false);
    ctl.abort();
  });

  it("leaves a candidate someone else decided and moves on", async () => {
    const { host, ctx, ctl } = await mountReview();
    vi.mocked(api.decideCandidate).mockRejectedValue(
      new ApiError(409, "this candidate was already decided", {
        code: api.ERR.candidateDecided,
      }),
    );
    // The reload no longer lists it; the decided list brings what the other person did.
    const rest = [group("SHOP-1", [merge]), groups[1]];
    vi.mocked(api.listCandidates).mockImplementation((_p, state) =>
      Promise.resolve({
        groups: state === "decided" ? [group("SHOP-1", [cand("a", { state: "discarded" })])] : rest,
        counts: { pending: 0, recommended: 0, tasks: 0 },
      }),
    );
    q(host, '[data-trv-act="approve"]')?.click();
    await flush();
    expect(ctx.toast).toHaveBeenCalledWith(
      "That candidate was already decided elsewhere. It's off the list now.",
      "info",
    );
    expect(q(host, ".trv-foot-err")).toBeNull();
    expect(host.querySelector('[data-trv-open="a"]')).toBeNull();
    expect(q(host, ".trv-title")?.textContent).toBe("Candidate m");
    expect(ctx.go).toHaveBeenCalledWith(
      { tab: "review", params: { candidate: "m" } },
      { replace: true },
    );
    expect(ctx.setTabCount).toHaveBeenLastCalledWith("review", 4);
    expect(api.listCandidates).toHaveBeenCalledWith("p1", "decided");
    expect(q(host, ".trv-done-sum")?.textContent).toContain("1");
    ctl.abort();
  });

  it("replaces a candidate= that is not pending with the one shown, and says why", async () => {
    const gone = cand("q", { state: "discarded" });
    const decided = await mountReview({ candidate: "q" }, groups, [group("SHOP-0", [gone])]);
    expect(decided.ctx.go).toHaveBeenCalledWith(
      { tab: "review", params: { candidate: "a" } },
      { replace: true },
    );
    expect(q(decided.host, "[data-trv-link-note]")?.textContent).toBe(
      "That candidate was already decided. This is the next one pending.",
    );
    expect(q(decided.host, ".trv-title")?.textContent).toBe("Candidate a");
    // Moving on clears the note.
    q(decided.host, '[data-trv-open="m"]')?.click();
    expect(q(decided.host, "[data-trv-link-note]")).toBeNull();
    decided.ctl.abort();

    const missing = await mountReview({ candidate: "nonexistent12345" });
    expect(q(missing.host, "[data-trv-link-note]")?.textContent).toBe(
      "No pending candidate matches that link. This is the next one pending.",
    );
    missing.ctl.abort();
  });

  it("keeps A, D and X out of an open proposal menu", async () => {
    const { host, m, ctl } = await mountReview({ candidate: "a" });
    await flush();
    const trigger = q(host, '[data-trv-tok="where"]');
    expect(trigger).not.toBeNull();
    trigger?.click();
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(m.onKey?.(key("a"))).toBe(false);
    expect(m.onKey?.(key("x"))).toBe(false);
    expect(api.decideCandidate).not.toHaveBeenCalled();
    ctl.abort();
  });

  it("says where the case runs with the project's environment names", async () => {
    const { host, ctl } = await mountReview({ candidate: "a" });
    await flush();
    const sent = q(host, ".trv-sent")?.cloneNode(true) as HTMLElement;
    for (const menu of sent.querySelectorAll(".menu")) menu.remove();
    expect(sent.textContent).toBe(
      "It goes into no feature, joins no collection and runs only on E2E example.",
    );
    expect(q(host, ".trv-why")?.textContent).toBe(
      "The agent proposed keeping it off production because it couldn't confirm it changes no data.",
    );
    expect(host.textContent).not.toContain("Staging");
    ctl.abort();
  });

  it("does not claim collections a merge target is not in", async () => {
    const { host, ctl } = await mountReview({ candidate: "m" });
    expect(q(host, ".trv-how-text")?.textContent).toBe(
      "EV-14 keeps this recording and isn't in any collection. No new case is created.",
    );
    ctl.abort();
  });

  it("says a whole-library collection runs the case even without a pick", async () => {
    const cols = [
      { id: "k1", name: "Smoke", mode: "pick", position: 0 },
      { id: "k2", name: "Nightly", mode: "all", position: 1 },
    ] as never;
    const { host, ctl } = await mountReview({ candidate: "a" }, groups, [], cols);
    await flush();
    const sent = q(host, ".trv-sent")?.cloneNode(true) as HTMLElement;
    for (const menu of sent.querySelectorAll(".menu")) menu.remove();
    expect(sent.textContent).toBe(
      "It goes into no feature, joins no collection and runs only on E2E example. " +
        "It still runs in Nightly, where every library case runs.",
    );
    ctl.abort();
  });

  const approvedA = () =>
    ({
      candidate: { ...cand("a"), state: "discarded" },
      case: null,
      message: { code: "discarded", args: {} },
      next_id: "m",
      dropped_checks: [],
    }) as never;

  it("does not undo twice when the toast's Deshacer comes after the panel's", async () => {
    const { host, ctx, ctl } = await mountReview();
    vi.mocked(api.decideCandidate).mockResolvedValue(approvedA());
    vi.mocked(api.undoCandidates).mockResolvedValue({ results: [{ id: "a", ok: true }] });
    q(host, '[data-trv-act="discard"]')?.click();
    await flush();
    const dismiss = (vi.mocked(ctx.undoToast).mock.calls[0] as unknown[])[2] as
      AbortSignal | undefined;
    expect(dismiss?.aborted).toBe(false);
    q(host, '[data-trv-undo="a"]')?.click();
    await flush();
    expect(api.undoCandidates).toHaveBeenCalledTimes(1);
    // The panel's undo closes the toast: its Deshacer has nothing left to undo.
    expect(dismiss?.aborted).toBe(true);
    const undo = vi.mocked(ctx.undoToast).mock.calls[0][1];
    await undo();
    expect(api.undoCandidates).toHaveBeenCalledTimes(1);
    expect(ctx.toast).toHaveBeenCalledWith("You already undid it. It's back on the list.", "info");
    ctl.abort();
  });

  it("reads a stale undo of a candidate that is pending again as already undone", async () => {
    const { host, ctx, ctl } = await mountReview();
    vi.mocked(api.decideCandidate).mockResolvedValue(approvedA());
    // Undone in another tab: the daemon refuses it as stale, and the reload lists it as pending.
    vi.mocked(api.undoCandidates).mockResolvedValue({
      results: [
        {
          id: "a",
          ok: false,
          code: api.ERR.candidateUndoStale,
          error: "this decision can no longer be undone",
        },
      ],
    });
    q(host, '[data-trv-act="discard"]')?.click();
    await flush();
    const undo = vi.mocked(ctx.undoToast).mock.calls[0][1];
    await expect(undo()).resolves.toBeUndefined();
    expect(ctx.toast).toHaveBeenCalledWith("You already undid it. It's back on the list.", "info");
    expect(q(host, ".trv-title")?.textContent).toBe("Candidate a");
    ctl.abort();
  });

  it("keeps focus on the foot action after a decision and on the title after an undo", async () => {
    const { host, ctx, ctl } = await mountReview();
    vi.mocked(api.decideCandidate).mockResolvedValue(approvedA());
    vi.mocked(api.undoCandidates).mockResolvedValue({ results: [{ id: "a", ok: true }] });
    const btn = q(host, '[data-trv-act="discard"]');
    btn?.focus();
    btn?.click();
    await flush();
    expect(q(host, ".trv-title")?.textContent).toBe("Candidate m");
    expect(document.activeElement?.getAttribute("data-trv-act")).toBe("discard");
    expect(host.contains(document.activeElement)).toBe(true);
    const undo = vi.mocked(ctx.undoToast).mock.calls[0][1];
    await undo();
    await flush();
    expect(q(host, ".trv-title")?.textContent).toBe("Candidate a");
    expect(document.activeElement).toBe(q(host, ".trv-title"));
    ctl.abort();
  });

  it("moves focus to the next candidate's title after a letter decision", async () => {
    const { host, m, ctl } = await mountReview();
    vi.mocked(api.decideCandidate).mockResolvedValue(approvedA());
    (document.activeElement as HTMLElement | null)?.blur();
    expect(m.onKey?.(key("d"))).toBe(true);
    await flush();
    expect(q(host, ".trv-title")?.textContent).toBe("Candidate m");
    expect(document.activeElement).toBe(q(host, ".trv-title"));
    ctl.abort();
  });

  it("says when nothing is left", async () => {
    const { host, ctl } = await mountReview({}, []);
    expect(host.textContent).toContain("Nothing left to review");
    ctl.abort();
  });
});

describe("a candidate whose main run did not happen", () => {
  const check = {
    label: "See the URL",
    expected: "",
    observed: "",
    pass: null,
    measured: false,
    metric: "",
    value: null,
  };
  const page = {
    case: { take: null },
    selected: null,
    steps: [
      {
        index: 0,
        kind: "",
        label: "Open",
        start_ms: null,
        end_ms: null,
        wait_cut_ms: 0,
        shot_artifact_ids: [],
        ran: false,
        error: "",
        checks: [check],
      },
    ],
  };

  it("shows its steps with unmarked checks, not as not reached", () => {
    const d = { ...detailOf(cand("a")), page } as never;
    const r = candidateSteps(cand("a"), d, () => []);
    expect(r.noVerdicts).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.steps[0].ran).toBe(true);
    const blockedRow = candidateSteps(cand("b", { suggestion: "blocked" }), d, () => []);
    expect(blockedRow).toMatchObject({ noVerdicts: true, blocked: true });
    // With the task run's chapters, the steps carry times: caption, ticks and seeking follow.
    const vtt = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500\nOpen\n";
    const timed = candidateSteps(cand("a"), d, () => [], parseChapters(vtt));
    expect(timed.steps[0]).toMatchObject({ start_ms: 0, end_ms: null, ran: true });
  });

  it("says why the Sandbox could not run, as the Entornos card does", () => {
    const why = (w: string) => reasonText("main_not_run", { why: w });
    expect(why("no_sandbox")).toBe("Couldn't check it on main: the project has no Sandbox.");
    expect(why("no_init_script")).toBe(
      "Couldn't check it on main: the project has no init script, so the Sandbox can't start.",
    );
    expect(why("no_preview_port")).toBe(
      "Couldn't check it on main: the init script doesn't say which port the app listens on.",
    );
    expect(why("sandbox_unavailable")).toBe(
      "Couldn't check it on main: the Sandbox can't start right now.",
    );
    expect(why("sandbox_failed")).toBe("Couldn't check it on main: the Sandbox didn't start.");
  });

  it("finds the newest recording of its test case in the task", () => {
    const run = (id: string, at: string, video: string) =>
      ({
        id,
        test_case_id: "tc-a",
        ran_at: at,
        video_attachment_id: video,
        vtt_attachment_id: video ? `${video}-vtt` : "",
      }) as never;
    const cases = [
      {
        id: "tc-a",
        runs: [
          run("1", "2026-12-01", "v-old"),
          run("2", "2026-12-03", "v-new"),
          run("3", "2026-12-04", ""),
        ],
      },
    ] as never;
    expect(taskRunVideo(cases, "tc-a")).toEqual({ video: "v-new", vtt: "v-new-vtt" });
    expect(taskRunVideo(cases, "tc-x")).toEqual({ video: "", vtt: "" });
  });

  const view = (index: number, kind: string, label: string, checks: string[] = []) => ({
    index,
    kind,
    label,
    start_ms: null,
    end_ms: null,
    wait_cut_ms: 0,
    shot_artifact_ids: [],
    ran: true,
    error: "",
    checks: checks.map((l) => ({ ...check, label: l })),
  });
  const cue = (n: number, from: string, to: string, title: string) =>
    `${n}\n00:00:${from} --> 00:00:${to}\n${title}`;
  const chapters = (...cues: string[]) => parseChapters(`WEBVTT\n\n${cues.join("\n\n")}\n`);

  // The chapters file has one cue per take step, checks included; the views fold the checks into
  // the action before them. Cue 3 ("See the URL") is step 2's check, not step 3.
  it("times each step by the cue that names it, not by position, when a check precedes an action", () => {
    const steps = [
      view(0, "goto", "Open the home"),
      view(1, "click", 'Tap "Learn more"', ["See the URL"]),
      view(2, "click", "Go back"),
    ];
    const got = timeSteps(
      steps,
      chapters(
        cue(1, "00.000", "01.500", "Open the home"),
        cue(2, "01.500", "03.000", 'Tap "Learn more" · ⏱ 1.2 s'),
        cue(3, "03.000", "04.500", "See the URL"),
        cue(4, "04.500", "06.000", "Go back"),
      ),
    );
    expect(got.map((s) => [s.start_ms, s.end_ms])).toEqual([
      [0, 1500],
      [1500, 4500],
      [4500, null],
    ]);
  });

  it("matches unlabeled steps by their target and keeps unnamed cues on the step before", () => {
    expect(stepHint({ kind: "click", label: 'click role=button[name="Pick Automatic"]' })).toBe(
      "Pick Automatic",
    );
    expect(stepHint({ kind: "goto", label: "goto https://example.com/" })).toBe(
      "https://example.com/",
    );
    expect(stepHint({ kind: "click", label: "Choose a plan" })).toBe("Choose a plan");
    const steps = [
      view(0, "goto", "goto https://example.com/"),
      view(1, "click", 'click role=button[name="Options"]', ["Options open"]),
      view(2, "click", 'click role=button[name="Pick Automatic"]'),
    ];
    const got = timeSteps(
      steps,
      chapters(
        cue(1, "00.000", "01.000", "Open https://example.com/"),
        cue(2, "01.000", "02.000", "A note the agent left"),
        cue(3, "02.000", "02.700", 'Click "Options"'),
        cue(4, "02.700", "04.000", "Options open"),
        cue(5, "04.000", "06.300", "Options panel"),
        cue(6, "06.300", "08.000", 'Click "Pick Automatic"'),
      ),
    );
    expect(got.map((s) => s.start_ms)).toEqual([0, 2000, 6300]);
    expect(got[1].end_ms).toBe(6300);
  });

  // With the take, each cue goes to the take step it names, and from there to its view: a check
  // before a later action stays on the action before it, a note that names a later step stays on
  // the step before it, and the runner's "Step n" names unlabeled take step n.
  it("times each step by the take step its cue names when a check precedes a later action", () => {
    const take = {
      steps: [
        { kind: "goto", url: "https://example.org/", label: "Open the home" },
        { kind: "verify", case: "Learn more is visible" },
        { kind: "note", text: "Next we tap Go back" },
        { kind: "click", target: 'role=link[name="Learn more"]' },
        { kind: "shot", shot: { name: "iana" } },
        { kind: "wait" },
        { kind: "click", label: "Go back" },
      ],
    };
    const steps = [
      view(0, "goto", "Open the home", ["Learn more is visible"]),
      view(1, "click", 'click role=link[name="Learn more"]'),
      view(2, "wait", "wait"),
      view(3, "click", "Go back"),
    ];
    const cues = chapters(
      cue(1, "00.000", "01.000", "Open the home"),
      cue(2, "01.000", "02.000", "Check: Learn more is visible"),
      cue(3, "02.000", "03.000", "Next we tap Go back"),
      cue(4, "03.000", "04.000", 'Click "Learn more" · ⏱ 0.8 s'),
      cue(5, "04.000", "05.000", "iana"),
      cue(6, "05.000", "06.000", "Step 6"),
      cue(7, "06.000", "07.000", "Go back"),
    );
    expect(timeSteps(steps, cues, take).map((s) => [s.start_ms, s.end_ms])).toEqual([
      [0, 3000],
      [3000, 5000],
      [5000, 6000],
      [6000, null],
    ]);
    // By the views' labels alone, the note's "Go back" would pull step 4 three cues early.
    expect(timeSteps(steps, cues).map((s) => s.start_ms)).not.toEqual([0, 3000, 5000, 6000]);
  });

  it("falls back to the views' labels when the take does not lay out as the views", () => {
    const got = timeSteps(
      [view(0, "goto", "Open the home"), view(1, "click", "Go back")],
      chapters(cue(1, "00.000", "01.000", "Open the home"), cue(2, "01.000", "02.000", "Go back")),
      { steps: [{ kind: "goto", label: "Open the home" }] },
    );
    expect(got.map((s) => s.start_ms)).toEqual([0, 1000]);
  });

  it("leaves a step no cue names without times instead of borrowing another's", () => {
    const got = timeSteps(
      [view(0, "goto", "Open the home"), view(1, "click", "Go back")],
      chapters(cue(1, "00.000", "01.000", "Open the home"), cue(2, "01.000", "02.000", "Step 2")),
    );
    expect(got.map((s) => [s.start_ms, s.end_ms])).toEqual([
      [0, null],
      [null, null],
    ]);
  });
});

describe("how it enters the library", () => {
  const env = (id: string, label: string, prod: boolean, kind = "project") =>
    ({ id, label, kind, is_production: prod }) as never;

  it("names the project's environments where the case runs", () => {
    const envs = [env("e1", "E2E example", false), env("e2", "E2E prod", true)];
    expect(whereText(envs)).toEqual({
      offProd: "only on E2E example",
      withProd: "on E2E example and E2E prod",
      offProdSub: "E2E example",
      withProdSub: "E2E example and E2E prod",
    });
    // Unknown names or no production environment: neutral words, never a made-up "Staging".
    expect(whereText([])).toMatchObject({
      offProd: "only outside production",
      withProd: "on production too",
      withProdSub: "",
    });
    expect(whereText([env("e1", "Dev", false)]).withProdSub).toBe(
      "no environment of the project is production",
    );
    const standalone = env("s1", "Shared", false, "standalone");
    expect(projectEnvs([standalone, ...envs]).map((e: { id: string }) => e.id)).toEqual([
      "e1",
      "e2",
    ]);
    expect(projectEnvs([standalone]).map((e: { id: string }) => e.id)).toEqual(["s1"]);
  });
});
