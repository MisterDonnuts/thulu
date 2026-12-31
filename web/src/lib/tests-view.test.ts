// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { t } from "../i18n";
import type { Visit } from "./rounds";
import type { TestCase, TestCaseRun } from "./test-cases";
import type { TaskLibraryLink } from "./tests-api";
import {
  accessFormHTML,
  accessProblem,
  barSegments,
  caseListHTML,
  caseRounds,
  caseStatusWord,
  criteriaOf,
  criterionState,
  groupCases,
  evidenceRun,
  handDone,
  handFocusTarget,
  handRunnerHTML,
  handTally,
  howStartsOpen,
  moreEntries,
  needGroups,
  needIcon,
  needsBlockHTML,
  OBSERVED_MAX,
  originOf,
  personRunFields,
  readableObserved,
  runRound,
  stageReruns,
  stepsOf,
  takeChecks,
  testsSummaryHTML,
  testsTabCount,
  testsViewHTML,
  verdictNeedsNote,
  type HandState,
  type NeedKindEntry,
  type TestsViewInput,
  type TestsViewState,
} from "./tests-view";

function tc(over: Partial<TestCase> = {}): TestCase {
  return {
    id: "c1",
    task_id: "t1",
    key: "TC-1",
    title: "Login works",
    description: "",
    steps: "",
    expected: "",
    priority: "medium",
    status: "pending",
    covered: false,
    position: 1,
    created_by: "",
    updated_by: "",
    created_at: "2026-09-30T10:00:00Z",
    updated_at: "2026-09-30T10:00:00Z",
    runs: [],
    ...over,
  };
}

function run(over: Partial<TestCaseRun> = {}): TestCaseRun {
  return {
    id: "r1",
    test_case_id: "c1",
    task_id: "t1",
    verdict: "pass",
    observed: "",
    note: "",
    video_attachment_id: "",
    take_attachment_id: "",
    report_id: "",
    comment_id: "",
    capture_attachment_ids: [],
    author: "tester",
    ran_at: "2026-10-01T10:00:00Z",
    ...over,
  };
}

function link(over: Partial<TaskLibraryLink> = {}): TaskLibraryLink {
  return { candidate_id: "", candidate_state: "", suggestion: "", library_case: null, ...over };
}

const CATALOG: NeedKindEntry[] = [
  {
    kind: "device",
    icon: "smartphone",
    order: 10,
    actions: ["by_hand", "skip"],
    secrets: false,
    title: "Physical device",
  },
  {
    kind: "third_party_account",
    icon: "globe",
    order: 20,
    actions: ["access", "by_hand", "skip"],
    secrets: true,
    title: "Third-party account",
  },
  {
    kind: "environment",
    icon: "server",
    order: 30,
    actions: ["access", "rerun", "skip"],
    secrets: true,
    title: "Environment",
  },
  {
    kind: "account",
    icon: "key",
    order: 40,
    actions: ["access", "by_hand", "skip"],
    secrets: true,
    title: "Account in the app",
  },
  {
    kind: "judgment",
    icon: "eye",
    order: 50,
    actions: ["review_video", "skip"],
    secrets: false,
    title: "A person's judgment",
  },
  {
    kind: "other",
    icon: "help",
    order: 90,
    actions: ["by_hand", "skip"],
    secrets: false,
    title: "Something else",
  },
];

function visit(stage: string, round: number, at: string): Visit {
  return { stage, round, at, until: "", from: "", via: "", byPerson: false, verdicts: [] };
}

function q<T extends Element = Element>(root: ParentNode, sel: string): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
}

function dom(html: string): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = html;
  return box;
}

function viewInput(over: Partial<TestsViewInput> = {}): TestsViewInput {
  return {
    cases: [],
    criteria: [],
    catalog: CATALOG,
    visits: [],
    attachments: [],
    environments: [],
    stopThread: "",
    md: (s) => `<p>${s}</p>`,
    attachmentURL: (id) => `http://d/a/${id}`,
    authorName: (a) => a || "someone",
    manualHTML: (c) => `<div class="manual" data-manual="${c.key}"></div>`,
    runHTML: (r) => `<article class="run" data-run="${r.id}"></article>`,
    capturesHTML: () => "",
    taskId: "t1",
    projectId: "p1",
    links: {},
    checks: () => null,
    ...over,
  };
}

function viewState(over: Partial<TestsViewState> = {}): TestsViewState {
  return {
    open: new Set(),
    criterion: "",
    criteriaOpen: false,
    form: "",
    readOnly: false,
    passAll: false,
    how: new Map(),
    manual: new Set(),
    tech: new Set(),
    hand: null,
    stageLabel: "Testing",
    canSendBack: true,
    canRerun: true,
    toolsHTML: "",
    notesHTML: "",
    ...over,
  };
}

describe("rounds", () => {
  it("reads a run's round from the daemon, else from the stage moves", () => {
    const visits = [
      visit("dev", 1, "2026-10-01T00:00:00Z"),
      visit("dev", 2, "2026-10-02T00:00:00Z"),
    ];
    expect(runRound(run({ round: 5 }), visits)).toBe(5);
    expect(runRound(run({ ran_at: "2026-10-01T12:00:00Z" }), visits)).toBe(1);
    expect(runRound(run({ ran_at: "2026-10-03T00:00:00Z" }), visits)).toBe(2);
  });

  it("keeps the last result of each round", () => {
    const c = tc({
      runs: [
        run({ id: "c", round: 2, verdict: "pass", ran_at: "2026-10-02T12:00:00Z" }),
        run({ id: "b", round: 2, verdict: "fail", ran_at: "2026-10-02T10:00:00Z" }),
        run({ id: "a", round: 1, verdict: "fail", ran_at: "2026-10-01T10:00:00Z" }),
      ],
    });
    const cells = caseRounds(c, []);
    expect(cells.get(2)).toEqual({ last: "pass", all: ["fail", "pass"] });
    expect(cells.get(1)?.last).toBe("fail");
  });
});

describe("grouping by need", () => {
  const blocked = (key: string, r: Partial<TestCaseRun>) =>
    tc({ key, status: "blocked", runs: [run({ verdict: "blocked", ...r })] });

  it("puts each blocked case under its hardest need, in catalog order", () => {
    const groups = needGroups(
      [
        blocked("TC-1", { needs: [{ kind: "account", label: "Admin login" }] }),
        blocked("TC-2", {
          needs: [
            { kind: "account", label: "Admin login" },
            { kind: "device", label: "An iPhone" },
          ],
        }),
        blocked("TC-3", { needs: [{ kind: "environment", label: "Staging URL" }] }),
        tc({ key: "TC-4", status: "pass" }),
      ],
      CATALOG,
    );
    expect(groups.map((g) => g.kind.kind)).toEqual(["device", "environment", "account"]);
    expect(groups[0].cases.map((c) => c.key)).toEqual(["TC-2"]);
    expect(groups[2].cases.map((c) => c.key)).toEqual(["TC-1"]);
    expect(groups[2].labels).toEqual(["Admin login"]);
  });

  it("files a case from an older agent, with no needs, under other", () => {
    const groups = needGroups([blocked("TC-1", {})], CATALOG);
    expect(groups.map((g) => g.kind.kind)).toEqual(["other"]);
    expect(groups[0].kind.actions).toEqual(["by_hand", "skip"]);
  });

  it("keeps a kind the catalog does not know, last, with by hand and skip", () => {
    const groups = needGroups(
      [blocked("TC-1", { needs: [{ kind: "satellite", label: "A dish" }] })],
      CATALOG,
    );
    expect(groups[0].kind).toMatchObject({ kind: "satellite", actions: ["by_hand", "skip"] });
  });

  it("collects the secrets once and counts what the agent tried and what writes data", () => {
    const secrets = [{ name: "ADMIN_PASSWORD", label: "Admin password" }];
    const groups = needGroups(
      [
        blocked("TC-1", {
          needs: [{ kind: "account", label: "Admin", secrets }],
          tried: "simulated",
          tried_result: "the form accepts a fake user",
          writes_data: true,
        }),
        blocked("TC-2", { needs: [{ kind: "account", label: "Admin", secrets }], tried: "none" }),
      ],
      CATALOG,
    );
    expect(groups[0]).toMatchObject({
      secrets,
      tried: 1,
      triedResult: "the form accepts a fake user",
      writesData: 1,
    });
  });

  it("reads the newest blocked run, not an older one", () => {
    const c = tc({
      key: "TC-1",
      status: "blocked",
      runs: [
        run({
          id: "new",
          verdict: "blocked",
          ran_at: "2026-10-02T00:00:00Z",
          needs: [{ kind: "device", label: "Phone" }],
        }),
        run({
          id: "old",
          verdict: "blocked",
          ran_at: "2026-10-01T00:00:00Z",
          needs: [{ kind: "account", label: "Login" }],
        }),
      ],
    });
    expect(needGroups([c], CATALOG)[0].kind.kind).toBe("device");
  });

  it("offers the catalog's actions on each row", () => {
    const cases = [
      blocked("TC-1", { needs: [{ kind: "environment", label: "Staging" }] }),
      blocked("TC-2", { needs: [{ kind: "judgment", label: "Copy" }] }),
    ];
    const box = dom(needsBlockHTML(viewInput({ cases }), viewState()));
    const env = q(box, '[data-kind="environment"]');
    expect(env.querySelector('[data-tv-form="access:environment"]')).not.toBeNull();
    expect(env.querySelector('[data-tv-action="rerun"]')).not.toBeNull();
    expect(env.querySelector("[data-tv-hand]")).toBeNull();
    const judgment = q(box, '[data-kind="judgment"]');
    expect(judgment.querySelector('.row-actions [data-tv-open="TC-2"]')?.textContent).toContain(
      t("lib.tests_view.needs.review_video"),
    );
    expect(box.querySelector('[data-tv-action="send_back"]')).not.toBeNull();
  });

  it("names each action in the Needs block as the open case does", () => {
    const cases = [
      blocked("TC-1", { needs: [{ kind: "account", label: "Login" }] }),
      blocked("TC-2", { needs: [{ kind: "device", label: "Phone" }] }),
    ];
    const box = dom(needsBlockHTML(viewInput({ cases }), viewState()));
    const label = (sel: string) => box.querySelector(sel)?.textContent.trim();
    expect(label('[data-tv-form="access:account"]')).toBe(t("lib.tests_view.result.give_access"));
    expect(label('[data-tv-form="skip:account"]')).toBe(t("lib.tests_view.result.skip"));
    expect(label('[data-kind="device"] [data-tv-hand]')).toBe(t("lib.tests_view.result.by_hand"));
    expect(t("lib.tests_view.result.give_access")).toBe("Give access");
  });

  it("offers no re-run where the column has no agent to run", () => {
    const cases = [blocked("TC-1", { needs: [{ kind: "environment", label: "Staging" }] })];
    const box = dom(needsBlockHTML(viewInput({ cases }), viewState({ canRerun: false })));
    expect(box.querySelector('[data-tv-action="rerun"]')).toBeNull();
    expect(box.querySelector('[data-tv-action="send_back"]')).not.toBeNull();
    expect(box.textContent).not.toContain(t("lib.tests_view.needs.rerun", { stage: "Testing" }));
    const ny = dom(needsBlockHTML(viewInput({ cases }), viewState()));
    expect(ny.querySelectorAll('[data-tv-action="rerun"]')).toHaveLength(2);
  });

  it("offers no access where the column has no agent to run", () => {
    const cases = [blocked("TC-3", { needs: [{ kind: "account", label: "Admin login" }] })];
    const box = dom(
      needsBlockHTML(viewInput({ cases }), viewState({ canRerun: false, form: "access:account" })),
    );
    expect(box.querySelector('[data-tv-form="access:account"]')).toBeNull();
    expect(box.querySelector("[data-tv-access]")).toBeNull();
    expect(box.querySelector('[data-tv-form="skip:account"]')).not.toBeNull();
    const res = dom(
      caseListHTML(viewInput({ cases }), viewState({ open: new Set(["TC-3"]), canRerun: false })),
    );
    const acts = [
      ...res.querySelectorAll<HTMLButtonElement>("[data-tv-result] .callout-actions button"),
    ];
    expect(acts.map((b) => b.textContent)).toEqual([
      t("lib.tests_view.result.by_hand"),
      t("lib.tests_view.result.skip"),
    ]);
    expect(acts[0].classList.contains("btn-primary")).toBe(true);
  });

  it("names the section with a whole sentence", () => {
    expect(t("lib.tests_view.needs.title")).toBe("To finish testing, a person needs to step in");
  });

  it("gives a reader the needs with no action", () => {
    const cases = [blocked("TC-1", { needs: [{ kind: "account", label: "Admin" }] })];
    const box = dom(
      needsBlockHTML(viewInput({ cases, stopThread: "c9" }), viewState({ readOnly: true })),
    );
    expect(box.querySelector("[data-tv-form]")).toBeNull();
    expect(box.querySelector('[data-tv-stop="c9"]')).not.toBeNull();
  });

  it("maps catalog icons the sprite lacks", () => {
    expect(needIcon("smartphone")).toBe("monitor");
    expect(needIcon("key")).toBe("lock");
    expect(needIcon("server")).toBe("server");
    expect(needIcon("rocket")).toBe("help");
  });

  it("counts the tab by what waits for a person", () => {
    expect(testsTabCount([tc({ status: "blocked" }), tc({ status: "pass" })])).toEqual({
      n: 1,
      warn: true,
    });
    expect(testsTabCount([tc({ status: "pass" }), tc({ status: "fail" })])).toEqual({
      n: 2,
      warn: false,
    });
  });
});

describe("the access form", () => {
  const g = needGroups(
    [
      tc({
        key: "TC-1",
        status: "blocked",
        runs: [
          run({
            verdict: "blocked",
            needs: [
              {
                kind: "account",
                label: "Admin",
                secrets: [
                  { name: "ADMIN_PASSWORD", label: "Admin password" },
                  { name: "ADMIN_USER", label: "Admin user" },
                ],
              },
            ],
          }),
        ],
      }),
    ],
    CATALOG,
  )[0];

  it("asks for each secret, hiding the ones that look like passwords", () => {
    const box = dom(
      accessFormHTML(g, { environments: [{ id: "e1", label: "Staging", allowed: true }] }),
    );
    expect(q<HTMLInputElement>(box, '[data-tv-secret="ADMIN_PASSWORD"]').type).toBe("password");
    expect(q<HTMLInputElement>(box, '[data-tv-secret="ADMIN_USER"]').type).toBe("text");
    expect(box.querySelector("[data-tv-env] option")?.getAttribute("value")).toBe("e1");
  });

  it("says so and does not submit when there is no environment to keep secrets in", () => {
    const box = dom(
      accessFormHTML(g, { environments: [{ id: "e1", label: "Prod", allowed: false }] }),
    );
    expect(box.querySelector("[data-tv-env]")).toBeNull();
    expect(q<HTMLButtonElement>(box, '[type="submit"]').disabled).toBe(true);
  });

  it("waits for the environments instead of saying there is none", () => {
    const box = dom(accessFormHTML(g, { environments: [], environmentsLoading: true }));
    expect(box.querySelector('[role="status"]')?.textContent).toBe(
      t("lib.tests_view.access.environments_loading"),
    );
    expect(box.textContent).not.toContain(t("lib.tests_view.access.no_environment"));
    expect(q<HTMLButtonElement>(box, '[type="submit"]').disabled).toBe(true);
  });

  it("names the first missing secret, then the environment", () => {
    const names = ["A", "B"];
    expect(accessProblem(names, { secrets: { A: "x" }, environment: "e" })).toEqual({
      problem: "secret",
      name: "B",
    });
    expect(accessProblem(names, { secrets: { A: "x", B: "y" }, environment: "" })).toEqual({
      problem: "environment",
    });
    expect(accessProblem([], { secrets: {}, environment: "" })).toEqual({ problem: null });
  });
});

describe("criteria", () => {
  const cases = [
    tc({ key: "TC-1", covers: ["AC-1"], status: "pass" }),
    tc({ key: "TC-2", covers: ["AC-1", "AC-2"], status: "pass" }),
    tc({ key: "TC-3", covers: ["AC-2"], status: "waived" }),
    tc({ key: "TC-4", covers: ["AC-3"], status: "fail" }),
    tc({ key: "TC-5", covers: ["AC-4"], status: "blocked" }),
    tc({ key: "TC-6", covers: ["AC-5"], status: "pass" }),
    tc({ key: "TC-7", covers: ["AC-5"], status: "pending" }),
    tc({ key: "TC-8", covers: ["AC-6"], status: "pending" }),
  ];

  it("reads each criterion's state from the cases that cover it", () => {
    expect(criterionState("AC-1", cases)).toBe("ok");
    expect(criterionState("AC-2", cases)).toBe("waived");
    expect(criterionState("AC-3", cases)).toBe("fail");
    expect(criterionState("AC-4", cases)).toBe("wait");
    expect(criterionState("AC-5", cases)).toBe("part");
    expect(criterionState("AC-6", cases)).toBe("untested");
    expect(criterionState("AC-9", cases)).toBe("none");
  });

  it("takes the daemon's criteria, else the brief's AC-n lines", () => {
    expect(criteriaOf({ criteria: [{ key: "AC-1", text: "Saved" }], body: "" })).toEqual([
      { key: "AC-1", text: "Saved" },
    ]);
    const body =
      "Intro\n\n## Acceptance criteria\n\n- **AC-1** The form saves\n- [ ] AC-2: It shows an error\n\n## Notes\nAC-3 not a criterion";
    expect(criteriaOf({ criteria: null, body })).toEqual([
      { key: "AC-1", text: "The form saves" },
      { key: "AC-2", text: "It shows an error" },
    ]);
    expect(criteriaOf({ body: "no criteria" })).toEqual([]);
  });

  it("draws one tag per criterion that filters the list, and the counts", () => {
    const criteria = [1, 2, 3].map((n) => ({ key: `AC-${n}`, text: `Criterion ${n}` }));
    const box = dom(
      testsSummaryHTML(viewInput({ cases, criteria }), viewState({ criterion: "AC-2" })),
    );
    expect(box.textContent).toContain(t("lib.tests_view.summary.pass", { pass: 3, total: 8 }));
    expect(box.textContent).toContain(t("lib.tests_view.summary.proven", { proven: 1, total: 3 }));
    const tags = box.querySelectorAll<HTMLButtonElement>("button[data-tv-ac]");
    expect(tags).toHaveLength(3);
    expect(tags[1].getAttribute("aria-pressed")).toBe("true");
    expect(tags[2].className).toContain("danger");
  });

  it("lists only the cases of the picked criterion", () => {
    const criteria = [{ key: "AC-2", text: "Second" }];
    const box = dom(caseListHTML(viewInput({ cases, criteria }), viewState({ criterion: "AC-2" })));
    expect([...box.querySelectorAll<HTMLElement>(".tc-case")].map((e) => e.dataset.key)).toEqual([
      "TC-3",
      "TC-2",
    ]);
    expect(box.querySelector('[role="status"] [data-tv-ac="AC-2"]')).not.toBeNull();
    expect(box.textContent).toContain("AC-2 Second");
  });

  it("sizes the bar's segments by the share of each status", () => {
    const segs = barSegments([
      tc({ status: "pass" }),
      tc({ status: "pass" }),
      tc({ status: "blocked" }),
      tc({ status: "pending" }),
    ]);
    expect(segs).toEqual([
      { group: "pass", pct: 50 },
      { group: "blocked", pct: 25 },
    ]);
    expect(barSegments([])).toEqual([]);
  });

  it("keys the tags by proven, partly and waiting", () => {
    const criteria = [{ key: "AC-1", text: "One" }];
    const box = dom(testsSummaryHTML(viewInput({ cases, criteria }), viewState()));
    const parts = box.querySelectorAll('.tv-acs-row > [aria-hidden="true"] > span');
    expect([...parts].map((e) => e.textContent.trim())).toEqual([
      t("lib.tests_view.criteria.key.ok"),
      t("lib.tests_view.criteria.key.part"),
      t("lib.tests_view.criteria.key.wait"),
    ]);
  });

  it("names who wrote the criteria beside Read the criteria, when it is known", () => {
    const criteria = [{ key: "AC-1", text: "One" }];
    const summary = (by?: string) =>
      dom(testsSummaryHTML(viewInput({ cases, criteria, criteriaBy: by }), viewState()))
        .querySelector("[data-tv-criteria] summary")
        ?.textContent.trim();
    expect(summary("thulu-refiner")).toBe(
      `${t("lib.tests_view.criteria.read")}${t("lib.tests_view.criteria.written_by", { who: "thulu-refiner" })}`,
    );
    expect(summary()).toBe(t("lib.tests_view.criteria.read"));
  });

  it("writes who ran last inside the sentence, in lower case for the viewer", () => {
    const ran = [tc({ status: "pass", runs: [run({ author: "ana" })] })];
    const box = dom(
      testsSummaryHTML(
        viewInput({
          cases: ran,
          authorName: (a, inSentence) => (a === "ana" ? (inSentence ? "you" : "You") : a),
        }),
        viewState(),
      ),
    );
    expect(q(box, ".tv-sum > :first-child .meta-line").textContent.trim()).toMatch(/you$/);
  });
});

describe("the case list", () => {
  it("groups the cases in the order a person reads them, with the group's titles", () => {
    const cases = ["pass", "pending", "fail", "blocked", "waived", "queued", "skipped"].map(
      (status, i) => tc({ id: `c${i}`, key: `TC-${i}`, status: status as TestCase["status"] }),
    );
    expect(groupCases(cases).map((g) => [g.group, g.cases.length])).toEqual([
      ["fail", 1],
      ["blocked", 1],
      ["queued", 1],
      ["untested", 2],
      ["waived", 1],
      ["pass", 1],
    ]);
    const box = dom(caseListHTML(viewInput({ cases }), viewState()));
    const titles = [...box.querySelectorAll(".group-head-title")].map((e) => e.textContent);
    expect(titles).toEqual([
      t("lib.tests_view.groups.fail"),
      t("lib.tests_view.groups.blocked"),
      t("lib.tests_view.groups.queued"),
      t("lib.tests_view.groups.untested"),
      t("lib.tests_view.groups.waived"),
      t("lib.tests_view.groups.pass"),
    ]);
    expect(box.querySelector(".group-head-meta")?.textContent).toBe("1");
  });

  it("folds the passed cases after three, naming the rest, until asked", () => {
    const cases = [1, 2, 3, 4, 5].map((n) =>
      tc({ id: `c${n}`, key: n < 5 ? `EV-${n}` : "TC-1", status: "pass" }),
    );
    const links = {
      c1: link({ library_case: { id: "l1", key: "EV-1" } }),
      c2: link({ library_case: { id: "l2", key: "EV-2" } }),
    };
    const box = dom(caseListHTML(viewInput({ cases, links }), viewState()));
    expect(box.querySelectorAll("[data-tv-toggle]")).toHaveLength(3);
    expect(box.querySelector("[data-tv-pass-all]")?.textContent).toBe(
      t("lib.tests_view.list.more_passed", { count: 2, keys: "EV-4, TC-1" }),
    );
    expect(box.querySelector(".group-head-meta")?.textContent).toBe(
      `5 · ${t("lib.tests_view.list.in_library", { count: 2 })}`,
    );
    const all = dom(caseListHTML(viewInput({ cases, links }), viewState({ passAll: true })));
    expect(all.querySelectorAll("[data-tv-toggle]")).toHaveLength(5);
    expect(all.querySelector("[data-tv-pass-all]")).toBeNull();
    const opened = dom(
      caseListHTML(viewInput({ cases, links }), viewState({ open: new Set(["TC-1"]) })),
    );
    expect(opened.querySelectorAll("[data-tv-toggle]")).toHaveLength(5);
  });

  it("opens a case with a button named after it", () => {
    const cases = [tc({ id: "a", key: "TC-1", title: "Pays by card", status: "pass" })];
    const row = (open: string[]) =>
      dom(caseListHTML(viewInput({ cases }), viewState({ open: new Set(open) }))).querySelector(
        "button[data-tv-toggle]",
      );
    expect(q(row([]) as Element, ".row-lead").textContent).toContain("TC-1");
    expect(q(row([]) as Element, ".row-title").textContent).toBe("Pays by card");
    expect(row([])?.getAttribute("aria-expanded")).toBe("false");
    expect(row(["TC-1"])?.getAttribute("aria-expanded")).toBe("true");
    expect(row(["TC-1"])?.getAttribute("aria-controls")).toBe("tv-detail-TC-1");
  });

  it("tags each row with where the case stands with the library", () => {
    const cases = ["a", "b", "c", "d", "e"].map((id, i) =>
      tc({ id, key: `TC-${i + 1}`, status: "fail" }),
    );
    const links = {
      a: link({ library_case: { id: "l3", key: "EV-3" }, candidate_state: "approved" }),
      b: link({ candidate_state: "pending" }),
      c: link({ candidate_state: "expired" }),
      d: link({ candidate_state: "discarded" }),
    };
    const box = dom(caseListHTML(viewInput({ cases, links }), viewState()));
    const tag = (key: string) =>
      box.querySelector(`#tc-${key} .row-top > .tag`)?.textContent.trim() ?? "";
    expect(tag("TC-1")).toBe(`${t("lib.tests_view.origin.library")} EV-3`);
    expect(tag("TC-2")).toBe(t("lib.tests_view.origin.proposed"));
    expect(tag("TC-3")).toBe(t("lib.tests_view.origin.expired"));
    expect(tag("TC-4")).toBe(t("lib.tests_view.origin.discarded"));
    expect(tag("TC-5")).toBe("");
    expect(originOf(undefined)).toBeNull();
    const ev = { id: "l7", key: "EV-7" };
    expect(originOf(link({ library_case: ev, reuse: "library" }))).toEqual({
      kind: "reused",
      key: "EV-7",
    });
    expect(originOf(link({ library_case: ev, reuse: "extend" }))).toEqual({
      kind: "extends",
      key: "EV-7",
    });
    const unknown = dom(caseListHTML(viewInput({ cases, links: null }), viewState()));
    expect(unknown.querySelector(".row-top > .tag")).toBeNull();
  });

  it("shows the origin in the facts line too, for the phone", () => {
    const c = tc({ id: "a", key: "TC-1", status: "pass" });
    const links = { a: link({ library_case: { id: "l3", key: "EV-3" } }) };
    const box = dom(
      caseListHTML(viewInput({ cases: [c], links }), viewState({ open: new Set(["TC-1"]) })),
    );
    expect(box.querySelector(".tv-ends > .meta-line > span")?.textContent).toBe(
      `${t("lib.tests_view.origin.library")} EV-3`,
    );
  });
});

describe("the result of an opened case", () => {
  const open = (
    c: TestCase,
    input: Partial<TestsViewInput> = {},
    st: Partial<TestsViewState> = {},
  ) =>
    dom(
      caseListHTML(
        viewInput({ cases: [c], ...input }),
        viewState({ open: new Set([c.key]), ...st }),
      ),
    );
  const video = [{ id: "v1", filename: "run.webm", mime_type: "video/webm" }];

  it("says who passed it, in which round and when, what it saw, with the video and the checks at their minute", () => {
    const r = run({
      id: "r1",
      verdict: "pass",
      author: "qa-recorder",
      round: 12,
      observed: "Settings → Login opened the SSO screen.",
      video_attachment_id: "v1",
      take_attachment_id: "k1",
    });
    const box = open(tc({ status: "pass", runs: [r] }), {
      attachments: video,
      checks: () => ({
        state: "ready",
        checks: [
          { label: "Leaves the app for SSO", expected: "", observed: "", at: 41 },
          { label: "Never shows /", expected: "", observed: "", at: null },
        ],
      }),
    });
    const res = q(box, '[data-tv-result="ok"]');
    expect(q(res, ".callout-title").textContent).toBe(t("lib.tests_view.result.pass"));
    const by = [...res.querySelectorAll(".callout-head .meta-line > span")].map(
      (e) => e.textContent,
    );
    expect(by[0]).toBe("qa-recorder");
    expect(by[1]).toBe(t("lib.tests_view.result.round", { n: 12 }));
    expect(q(res, ".tv-stack > .note").textContent).toBe("Settings → Login opened the SSO screen.");
    expect(q(res, "video").getAttribute("src")).toBe("http://d/a/v1");
    const frame = q<HTMLElement>(res, "button.vv-frame[data-vv]");
    expect(frame.dataset.vvTitle).toBe("TC-1 · Login works");
    expect(q(frame, "video").hasAttribute("controls")).toBe(false);
    const items = res.querySelectorAll(".check-results li");
    expect(items).toHaveLength(2);
    expect(items[0].querySelector("svg")).not.toBeNull();
    expect(items[0].querySelector<HTMLElement>("[data-tv-seek]")?.dataset.tvSeek).toBe("41");
    expect(items[0].querySelector("[data-tv-seek]")?.textContent).toBe("0:41");
    expect(items[1].querySelector("[data-tv-seek]")).toBeNull();
    expect(box.querySelector("[data-tv-verdict]")).toBeNull();
  });

  it('shows a skeleton while the checks load, and "pass if" when the run has no take', () => {
    const r = run({ verdict: "pass", take_attachment_id: "k1" });
    const loading = open(tc({ status: "pass", expected: "A toast says saved", runs: [r] }), {
      checks: () => ({ state: "loading" }),
    });
    expect(loading.querySelector('[aria-busy="true"] .skeleton-lines')).not.toBeNull();
    const none = open(tc({ status: "pass", expected: "A toast says saved", runs: [r] }));
    expect(none.querySelector(".check-results li")?.textContent).toContain("A toast says saved");
    expect(none.querySelector("[data-tv-seek]")).toBeNull();
  });

  it("leaves raw agent text out of the pass block", () => {
    const pass = (observed: string) =>
      open(tc({ status: "pass", runs: [run({ verdict: "pass", observed })] }));
    const url =
      "http://localhost:5001/oauth/authorize?response_type=code&client_id=wRreQL9&state=zEat";
    expect(pass(url).querySelector(".tv-stack > .note")).toBeNull();
    expect(
      pass("Dark; Light Dark Automatic; 1; visible; 0").querySelector("[data-tv-result] .note"),
    ).toBeNull();
    expect(q(pass("The row reads Dark."), "[data-tv-result] .note").textContent).toBe(
      "The row reads Dark.",
    );
  });

  it("keeps the agent's video of a failure a person confirmed by hand", () => {
    const agent = run({
      id: "a",
      verdict: "fail",
      author: "agent:qa-recorder",
      observed: "Saved for store B",
      video_attachment_id: "v1",
      take_attachment_id: "k1",
      ran_at: "2026-10-01T10:00:00Z",
    });
    const person = run({
      id: "p",
      verdict: "fail",
      author: "ana",
      observed: "Still saves for B",
      ran_at: "2026-10-02T10:00:00Z",
    });
    const c = tc({ status: "fail", expected: "Saved for 4242", runs: [agent, person] });
    const seen: string[] = [];
    const box = open(c, {
      attachments: video,
      checks: (r) => {
        seen.push(r.id);
        return {
          state: "ready",
          checks: [{ label: "Saves for 4242", expected: "", observed: "", at: 3 }],
        };
      },
    });
    const res = q(box, '[data-tv-result="danger"]');
    expect(q(res, ".callout-head .meta-line > span").textContent).toBe("ana");
    expect(res.textContent).toContain("Still saves for B");
    expect(q(res, "video").getAttribute("src")).toBe("http://d/a/v1");
    expect(seen).toEqual(["a"]);
    expect(res.querySelector("[data-tv-seek]")?.textContent).toBe("0:03");
    const passed = run({
      id: "x",
      verdict: "pass",
      video_attachment_id: "v1",
      ran_at: "2026-09-01T00:00:00Z",
    });
    expect(evidenceRun(tc({ status: "fail", runs: [passed, person] }))?.id).toBe("p");
    expect(evidenceRun(c, (id) => id !== "v1" && id !== "k1")?.id).toBe("p");
  });

  it("puts Expected beside Saw for a failure, with the checks unmarked", () => {
    const r = run({ verdict: "fail", observed: "Saved for store B", round: 3 });
    const box = open(tc({ status: "fail", expected: "Saved for 4242", runs: [r] }), {
      checks: () => ({
        state: "ready",
        checks: [{ label: "Saves for 4242", expected: "", observed: "", at: 9 }],
      }),
    });
    const res = q(box, '[data-tv-result="danger"]');
    expect(q(res, ".callout-title").textContent).toBe(t("lib.tests_view.result.fail"));
    const words = (sel: string) => [...res.querySelectorAll(sel)].map((e) => e.textContent);
    expect(words("dt")).toEqual([
      t("lib.tests_view.result.expected"),
      t("lib.tests_view.result.saw"),
    ]);
    expect(words("dd")).toEqual(["Saved for 4242", "Saved for store B"]);
    expect(res.querySelector(".check-results li")?.textContent).toContain("Saves for 4242");
    expect(res.querySelector('.check-results use[href="#i-minus"]')).not.toBeNull();
  });

  it("names what is missing, what the agent did test and the three ways forward for a blocked case", () => {
    const r = run({
      verdict: "blocked",
      needs: [{ kind: "account", label: "A test account with a profile on 4242." }],
      tried: "partial",
      tried_result: "On localhost it keeps the per-store keys.",
    });
    const box = open(tc({ status: "blocked", runs: [r] }));
    const res = q(box, '[data-tv-result="warn"]');
    expect(q(res, ".callout-title").textContent).toBe(t("lib.tests_view.result.blocked"));
    expect(q(res, ".callout-head > .note").textContent).toBe("Account in the app");
    expect(res.textContent).toContain("A test account with a profile on 4242.");
    expect(res.textContent).toContain(
      t("lib.tests_view.result.tried", { result: "On localhost it keeps the per-store keys." }),
    );
    const buttons = [
      ...res.querySelectorAll<HTMLButtonElement>("[data-tv-result] .callout-actions button"),
    ];
    expect(buttons.map((b) => b.textContent)).toEqual([
      t("lib.tests_view.result.give_access"),
      t("lib.tests_view.result.by_hand"),
      t("lib.tests_view.result.skip"),
    ]);
    expect(buttons[0].classList.contains("btn-primary")).toBe(true);
    expect(buttons[0].dataset.tvGoform).toBe("access:account");
    expect(buttons[1].dataset.tvHand).toBe("account");
    expect(buttons[2].dataset.tvGoform).toBe("skip:account");
    const device = open(
      tc({
        status: "blocked",
        runs: [run({ verdict: "blocked", needs: [{ kind: "device", label: "An Android build" }] })],
      }),
    );
    const dev = [
      ...device.querySelectorAll<HTMLButtonElement>("[data-tv-result] .callout-actions button"),
    ];
    expect(dev.map((b) => b.textContent)).toEqual([
      t("lib.tests_view.result.by_hand"),
      t("lib.tests_view.result.skip"),
    ]);
    expect(dev[0].classList.contains("btn-primary")).toBe(true);
    expect(
      open(tc({ status: "blocked", runs: [r] }), {}, { readOnly: true }).querySelector(
        "[data-tv-result] .callout-actions",
      ),
    ).toBeNull();
  });

  it("says who skipped a case and why, with Test again", () => {
    const c = tc({
      status: "waived",
      runs: [run({ verdict: "waived", author: "ana", note: "No sandbox for payments" })],
    });
    const box = open(c);
    expect(box.textContent).toContain(t("lib.tests_view.detail.skipped_by", { who: "ana" }));
    const mid = open(c, { authorName: (_who, inSentence) => (inSentence ? "you" : "You") });
    expect(mid.textContent).toContain(t("lib.tests_view.detail.skipped_by", { who: "you" }));
    expect(box.textContent).toContain("No sandbox for payments");
    expect(q<HTMLElement>(box, "[data-tv-retest]").textContent).toBe(
      t("lib.tests_view.result.retest"),
    );
    expect(box.querySelector("[data-tv-verdict]")).toBeNull();
    expect(open(c, {}, { readOnly: true }).querySelector("[data-tv-retest]")).toBeNull();
  });

  it("says a case was not tested yet, or runs again", () => {
    const said = (status: TestCase["status"]) =>
      q(open(tc({ status })), "#tv-detail-TC-1 > .note").textContent;
    expect(said("pending")).toBe(t("lib.tests_view.result.not_tested"));
    expect(said("queued")).toBe(t("lib.tests_view.result.queued"));
  });
});

describe("how a case is tested", () => {
  const c = (over: Partial<TestCase> = {}) =>
    tc({
      preconditions: "Store 4242 with SSO on",
      steps: "1. Open /store/4242\n2. Open Settings\n3. Tap Login",
      expected: "The SSO sign-in page opens",
      ...over,
    });
  const how = (x: TestCase, st: Partial<TestsViewState> = {}) =>
    q<HTMLDetailsElement>(
      dom(caseListHTML(viewInput({ cases: [x] }), viewState({ open: new Set([x.key]), ...st }))),
      "[data-tv-how]",
    );

  it('folds the steps, the precondition and "pass if", counting the steps', () => {
    const d = how(c({ status: "pass" }));
    expect(d.open).toBe(false);
    const summary = q(d, "summary").textContent;
    expect(summary).toContain(t("lib.tests_view.how.title"));
    expect(summary).toContain(t("lib.tests_view.how.steps", { count: 3 }));
    const body = q(d, ".md");
    expect(q(body, "p").textContent).toBe(
      `${t("lib.tests_view.how.before")} Store 4242 with SSO on`,
    );
    expect(body.querySelectorAll("ol > li")).toHaveLength(3);
    expect(body.textContent).toContain(t("lib.tests_view.detail.pass_if"));
    expect(body.lastElementChild?.textContent).toBe("The SSO sign-in page opens");
  });

  it("opens only when the case waits for a person, or as the person left it", () => {
    expect(how(c({ status: "blocked" })).open).toBe(true);
    expect(how(c({ status: "fail" })).open).toBe(false);
    const hand: HandState = {
      kind: "device",
      title: "",
      icon: "",
      keys: ["TC-1"],
      at: 0,
      ticks: {},
      results: {},
    };
    expect(how(c({ status: "pending" }), { hand }).open).toBe(true);
    expect(howStartsOpen({ key: "TC-1", status: "pass" }, { hand: null })).toBe(false);
    expect(how(c({ status: "blocked" }), { how: new Map([["TC-1", false]]) }).open).toBe(false);
    expect(how(c({ status: "pass" }), { how: new Map([["TC-1", true]]) }).open).toBe(true);
  });
});

describe("the facts line and the More menu", () => {
  const openBox = (
    x: TestCase,
    input: Partial<TestsViewInput> = {},
    st: Partial<TestsViewState> = {},
  ) =>
    dom(
      caseListHTML(
        viewInput({ cases: [x], ...input }),
        viewState({ open: new Set([x.key]), ...st }),
      ),
    );
  const titles = (entries: ReturnType<typeof moreEntries>) =>
    entries.map((e) => ("sep" in e ? "—" : "title" in e ? e.title : ""));

  it("says what the case covers, its priority and one mark per round", () => {
    const x = tc({
      covers: ["AC-1", "AC-3"],
      priority: "critical",
      status: "pass",
      runs: [
        run({ id: "a", round: 1, verdict: "fail", ran_at: "2026-10-01T00:00:00Z" }),
        run({ id: "b", round: 2, verdict: "pass", ran_at: "2026-10-02T00:00:00Z" }),
      ],
    });
    const meta = q(openBox(x), ".tv-ends");
    expect(meta.textContent).toContain(t("lib.tests_view.meta.covers", { keys: "AC-1, AC-3" }));
    expect(meta.textContent).toContain(t("lib.tests_view.meta.priority.critical"));
    const tip = (n: number, s: TestCase["status"]) =>
      t("lib.tests_view.meta.round", { n, verdict: caseStatusWord(s) });
    const strip = q(meta, '.tv-rounds [role="img"]');
    expect(strip.getAttribute("aria-label")).toBe(`${tip(1, "fail")}, ${tip(2, "pass")}`);
    const cells = [...strip.children].map((e) => [e.className, e.getAttribute("title")]);
    expect(cells).toEqual([
      ["outcome-cell outcome-cell-danger", tip(1, "fail")],
      ["outcome-cell outcome-cell-ok", tip(2, "pass")],
    ]);
    expect(caseStatusWord("fail")).toBe(t("lib.tests_view.status.fail"));
    expect(q(openBox(tc()), ".tv-ends").textContent).toContain(
      t("lib.tests_view.meta.covers_none"),
    );
  });

  it("offers propose for a case with no link, and open in the library for one in it", () => {
    const x = tc({ id: "c9", key: "TC-9", runs: [run(), run({ id: "r2" })] });
    const cases = [tc({ id: "c0", key: "TC-0" }), x];
    const input = { cases, links: {}, projectId: "p1", taskId: "t1" };
    const none = moreEntries(x, 1, input, { readOnly: false });
    expect(titles(none)).toEqual([
      t("lib.tests_view.more.manual"),
      t("lib.tests_view.more.edit"),
      t("lib.tests_view.more.propose"),
      t("lib.tests_view.more.runs", { count: 2 }),
      "—",
      t("lib.tests_view.more.up"),
      t("lib.tests_view.more.down"),
      t("lib.tests_view.more.delete"),
    ]);
    const propose = none.find((e) => "title" in e && e.title === t("lib.tests_view.more.propose"));
    expect(propose && "href" in propose ? propose.href : "").toBe(
      "/tests/?project=p1&from_task=t1&from_tc=c9#new",
    );
    const down = none.find((e) => "title" in e && e.title === t("lib.tests_view.more.down"));
    expect(down && "disabled" in down ? down.disabled : undefined).toBe(true);
    const inLib = moreEntries(
      x,
      1,
      { ...input, links: { c9: link({ library_case: { id: "l", key: "EV-3" } }) } },
      { readOnly: false },
    );
    expect(titles(inLib)).not.toContain(t("lib.tests_view.more.propose"));
    const open = inLib.find(
      (e) => "title" in e && e.title === t("lib.tests_view.more.open_library"),
    );
    expect(open && "href" in open ? open.href : "").toBe("/tests/?project=p1#case-EV-3");
    for (const state of ["pending", "expired", "discarded"] as const) {
      const e = titles(
        moreEntries(
          x,
          1,
          { ...input, links: { c9: link({ candidate_state: state }) } },
          { readOnly: false },
        ),
      );
      expect(e).not.toContain(t("lib.tests_view.more.propose"));
      expect(e).not.toContain(t("lib.tests_view.more.open_library"));
    }
    expect(titles(moreEntries(x, 1, { ...input, links: null }, { readOnly: false }))).not.toContain(
      t("lib.tests_view.more.propose"),
    );
    expect(
      titles(moreEntries(x, 1, { ...input, projectId: "" }, { readOnly: false })),
    ).not.toContain(t("lib.tests_view.more.propose"));
  });

  it("leaves a reader only what reads", () => {
    const x = tc({ id: "c9", runs: [run()] });
    const links = { c9: link({ library_case: { id: "l", key: "EV-3" } }) };
    expect(
      titles(
        moreEntries(x, 0, { cases: [x], links, projectId: "p1", taskId: "t1" }, { readOnly: true }),
      ),
    ).toEqual([t("lib.tests_view.more.open_library"), t("lib.tests_view.more.runs", { count: 1 })]);
    const bare = tc({ id: "c8" });
    expect(openBox(bare, {}, { readOnly: true }).querySelector("[data-tv-more]")).toBeNull();
    const box = openBox(x, { links });
    const more = q<HTMLElement>(box, "[data-tv-more]");
    expect(more.textContent).toBe(t("lib.tests_view.more.button"));
    const menu = document.createElement("div");
    menu.innerHTML = box.innerHTML;
    expect(q(box, `#${more.getAttribute("aria-controls")}`).getAttribute("role")).toBe("menu");
  });

  it("opens change by hand and the runs with their technical detail from the menu", () => {
    const x = tc({
      status: "pass",
      runs: [run({ id: "r1", observed: "Saw it", note: "Long note" })],
    });
    const plain = openBox(x);
    expect(plain.querySelector(".tv-manual, .tv-tech")).toBeNull();
    const both = openBox(x, {}, { manual: new Set(["TC-1"]), tech: new Set(["TC-1"]) });
    const manual = q(both, ".tv-manual");
    expect(manual.querySelectorAll("[data-tv-verdict]")).toHaveLength(3);
    expect(manual.querySelector('[data-manual="TC-1"]')).not.toBeNull();
    const tech = q<HTMLDetailsElement>(both, "details.tv-tech");
    expect(tech.open).toBe(true);
    expect(tech.querySelector(".tv-stack .note:not(h4)")?.textContent).toBe("Saw it");
    expect(tech.querySelector(".tv-stack details .md")).not.toBeNull();
    expect(tech.querySelector('[data-run="r1"]')).not.toBeNull();
    expect(tech.querySelector("h4")?.textContent).toBe(t("lib.tests_view.detail.seen"));
    const byAgent = tc({
      status: "pass",
      runs: [run({ id: "r1", observed: "Saw it", author: "agent:qa-recorder" })],
    });
    const agentTech = q(openBox(byAgent, {}, { tech: new Set(["TC-1"]) }), "details.tv-tech");
    expect(agentTech.querySelector("h4")?.textContent).toBe(t("lib.tests_view.detail.saw"));
    expect(
      openBox(x, {}, { manual: new Set(["TC-1"]), readOnly: true }).querySelector(".tv-manual"),
    ).toBeNull();
  });

  it("shows the runs of a case ten at a time, each with its record inside", () => {
    const runs = Array.from({ length: 14 }, (_, i) =>
      run({ id: `r${i}`, observed: `saw ${i}`, ran_at: new Date(2026, 11, 1 + i).toISOString() }),
    );
    const box = openBox(tc({ status: "pass", runs }), {}, { tech: new Set(["TC-1"]) });
    expect(box.querySelectorAll(".tv-tech .log-entry")).toHaveLength(10);
    const newest = q(box, ".tv-tech .log-entry");
    expect(newest.querySelector(".log-teaser")?.textContent).toBe("saw 13");
    expect(newest.querySelector('.log-body [data-run="r13"]')).not.toBeNull();
    expect(box.querySelector("[data-log-more]")?.textContent).toContain("4");
  });
});

describe("checks from a take", () => {
  const chapters = [
    { start: 0, title: "Abrir https://app/store/4242" },
    { start: 6.2, title: 'Clic en "Login"' },
    { start: 9, title: "Verificar La sesión se guarda para 4242" },
    { start: 14, title: "Abrir https://app/store/4343" },
  ];

  it("folds the verify steps by case and finds each one's minute", () => {
    const take = {
      steps: [
        { kind: "goto", url: "https://app/store/4242" },
        { kind: "click", target: 'role=button[name="Login"]' },
        { kind: "verify", case: "Vuelve de SSO a /callback", expected: "/callback" },
        {
          kind: "verify",
          case: "La sesión se guarda para 4242",
          expected: "4242",
          observed: "4242",
        },
        { kind: "goto", url: "https://app/store/4343" },
        { kind: "verify", case: "La sesión se guarda para 4242", expected: "", observed: "again" },
        { kind: "note", text: "done" },
      ],
    };
    expect(takeChecks(take, chapters)).toEqual([
      { label: "Vuelve de SSO a /callback", expected: "/callback", observed: "", at: 6.2 },
      { label: "La sesión se guarda para 4242", expected: "4242", observed: "4242", at: 9 },
    ]);
  });

  it("keeps only the case's own checks from a take that films several cases, as sentences", () => {
    const shared = {
      steps: [
        { kind: "click", label: "Tap the Color Scheme row" },
        { kind: "verify", case: "TC-1", label: "The row reads Dark", expected: "Dark" },
        { kind: "verify", case: "F3", label: "F3: focus lands on the option", expected: "visible" },
        { kind: "verify", case: "TC-10", label: "The picker is closed", expected: "0" },
        { kind: "verify", case: "TC-1", label: "The row reads Automatic", expected: "Automatic" },
        { kind: "verify", case: "tc-1", label: "The row reads Dark", observed: "Dark" },
      ],
    };
    const marks = [
      { start: 0, title: "Tap the Color Scheme row" },
      { start: 6, title: "The row reads Dark" },
      { start: 18, title: "The picker is closed" },
      { start: 30, title: "The row reads Automatic" },
    ];
    expect(takeChecks(shared, marks, "TC-1")).toEqual([
      { label: "The row reads Dark", expected: "Dark", observed: "Dark", at: 6 },
      { label: "The row reads Automatic", expected: "Automatic", observed: "", at: 30 },
    ]);
    expect(takeChecks(shared, marks, "TC-10").map((c) => c.label)).toEqual([
      "The picker is closed",
    ]);
    expect(takeChecks(shared, marks, "TC-2")).toEqual([]);
    expect(takeChecks({ steps: [{ kind: "verify", case: "TC-1" }] }, marks, "TC-1")).toEqual([]);
  });

  it("leaves the minute out when nothing matches, and reads nothing from a broken take", () => {
    expect(takeChecks({ steps: [{ kind: "verify", case: "X" }] }, chapters)).toEqual([
      { label: "X", expected: "", observed: "", at: null },
    ]);
    expect(takeChecks({ steps: [{ kind: "verify", case: "X" }] }, [])[0].at).toBeNull();
    expect(takeChecks(null, chapters)).toEqual([]);
    expect(takeChecks({ steps: "nope" }, chapters)).toEqual([]);
    expect(takeChecks({ take: { steps: [{ kind: "verify", case: "Y" }] } }, [])).toHaveLength(1);
  });
});

describe("the tab", () => {
  it("splits steps into lines without their numbers", () => {
    expect(stepsOf({ steps: "1. Open\n2) Click\n- Save\n\n" })).toEqual(["Open", "Click", "Save"]);
  });

  it("puts the summary, the needs and the list in one tab", () => {
    const cases = [tc({ key: "TC-1", status: "blocked", runs: [run({ verdict: "blocked" })] })];
    const box = dom(testsViewHTML(viewInput({ cases }), viewState()));
    expect(box.querySelector(".tv-sum")).not.toBeNull();
    expect(box.querySelector("#tv-needs")).not.toBeNull();
    expect(box.querySelector("#tv-cases-h")).not.toBeNull();
  });
});

describe("testing by hand", () => {
  const cases = [
    tc({
      key: "TC-1",
      status: "blocked",
      steps: "1. Plug the reader\n2. Tap the card",
      expected: "Paid",
    }),
    tc({ key: "TC-2", status: "blocked" }),
  ];
  const hand = (over: Partial<HandState> = {}): HandState => ({
    kind: "device",
    title: "Physical device",
    icon: "smartphone",
    keys: ["TC-1", "TC-2"],
    at: 0,
    ticks: {},
    results: {},
    ...over,
  });

  it("asks for a note to fail or skip, not to pass", () => {
    expect(verdictNeedsNote("pass", "")).toBe(false);
    expect(verdictNeedsNote("fail", " ")).toBe(true);
    expect(verdictNeedsNote("waived", "no reader")).toBe(false);
  });

  it("walks the cases with checkable steps", () => {
    const box = dom(handRunnerHTML(hand({ ticks: { "TC-1": [1] } }), viewInput({ cases })));
    const checks = box.querySelectorAll<HTMLInputElement>("[data-tv-tick]");
    expect(checks).toHaveLength(2);
    expect([checks[0].checked, checks[1].checked]).toEqual([false, true]);
    expect(box.querySelector('[data-tv-verdict="pass"][data-mode="hand"]')).not.toBeNull();
    expect(q<HTMLButtonElement>(box, '[data-tv-hgo="-1"]').disabled).toBe(true);
  });

  it("offers to save once every case has a result", () => {
    const results = {
      "TC-1": { v: "pass" as const, note: "" },
      "TC-2": { v: "fail" as const, note: "Declined" },
    };
    expect(handDone({ keys: ["TC-1", "TC-2"], results })).toBe(true);
    expect(handDone({ keys: ["TC-1", "TC-2"], results: { "TC-1": results["TC-1"] } })).toBe(false);
    expect(handTally({ keys: ["TC-1", "TC-2"], results })).toEqual({ pass: 1, fail: 1, waived: 0 });
    const box = dom(handRunnerHTML(hand({ results }), viewInput({ cases })));
    expect(box.querySelector("[data-tv-hand-save]")).not.toBeNull();
  });

  it("reviews a case with its result and note kept, and goes back to the summary", () => {
    const results = {
      "TC-1": { v: "pass" as const, note: "" },
      "TC-2": { v: "fail" as const, note: "Declined at the reader" },
    };
    const box = dom(
      handRunnerHTML(hand({ results, at: 1, reviewing: true }), viewInput({ cases })),
    );
    expect(box.querySelector("[data-tv-hand-save]")).toBeNull();
    expect(q<HTMLInputElement>(box, '[data-tv-note][data-mode="hand"]').value).toBe(
      "Declined at the reader",
    );
    expect(q(box, '[data-tv-verdict="fail"]').getAttribute("aria-pressed")).toBe("true");
    expect(q(box, '[data-tv-verdict="pass"]').getAttribute("aria-pressed")).toBe("false");
    expect(box.querySelector("[data-tv-hand-summary]")).not.toBeNull();
    const fresh = dom(handRunnerHTML(hand(), viewInput({ cases })));
    expect(fresh.querySelector("[data-tv-hand-summary]")).toBeNull();
    expect(q(fresh, '[data-tv-verdict="pass"]').getAttribute("aria-pressed")).toBe("false");
  });
});

describe("a person's note as run fields", () => {
  it("keeps a short note as observed", () => {
    expect(personRunFields("  Paid with the reader. ")).toEqual({
      observed: "Paid with the reader.",
    });
  });

  it("sends a long note whole in note with its first sentence as observed", () => {
    const long =
      `The reader declined the card. ${"Then it showed a long error. ".repeat(20)}`.trim();
    const out = personRunFields(long);
    expect(out).toEqual({ observed: "The reader declined the card.", note: long });
  });

  it("cuts a long first sentence to the limit", () => {
    const long = "x".repeat(OBSERVED_MAX + 50);
    const out = personRunFields(long);
    expect([...out.observed]).toHaveLength(OBSERVED_MAX);
    expect(out.observed.endsWith("…")).toBe(true);
    expect(out.note).toBe(long);
  });
});

describe("whether re-running the column starts an agent", () => {
  const col = (over: Partial<{ initial: boolean; terminal: boolean; virtual: boolean }> = {}) => ({
    id: "dev",
    ...over,
  });
  it("needs a working column with an agent on the task or the column's template", () => {
    expect(stageReruns(col(), { dev: "developer" }, new Set())).toBe(true);
    expect(stageReruns(col(), {}, new Set(["dev"]))).toBe(true);
    expect(stageReruns(col(), {}, new Set())).toBe(false);
    expect(stageReruns(col({ terminal: true }), { dev: "developer" }, new Set(["dev"]))).toBe(
      false,
    );
    expect(stageReruns(col({ initial: true }), { dev: "developer" }, new Set())).toBe(false);
    expect(stageReruns(col({ virtual: true }), { dev: "developer" }, new Set())).toBe(false);
    expect(stageReruns(undefined, { dev: "developer" }, new Set())).toBe(false);
  });
});

describe("what the agent saw, as a sentence", () => {
  it("keeps a sentence and leaves URLs, key=value, hashes and joined values out", () => {
    expect(readableObserved("  Settings shows the account name.  ")).toBe(
      "Settings shows the account name.",
    );
    expect(readableObserved("https://auth-dev.example.io/oauth/authorize?x=1")).toBe("");
    expect(readableObserved("lands on /store/4242?tab=2")).toBe("");
    expect(readableObserved("design.app_style=2")).toBe("");
    expect(readableObserved("commit 8c1f2a0e9b7d6c5a")).toBe("");
    expect(readableObserved("1; visible; 0")).toBe("");
    expect(readableObserved("Saved; then reloaded")).toBe("Saved; then reloaded");
    expect(readableObserved("El nombre es obligatorio.; El apellido es obligatorio.")).toBe("");
    expect(readableObserved(undefined)).toBe("");
  });

  it("leaves out two values joined by one semicolon", () => {
    const joined = "El correo electrónico es obligatorio; Introduce un correo electrónico válido.";
    expect(readableObserved(joined)).toBe("");
    const checks = [
      {
        label: 'Under Email: "El correo electrónico es obligatorio"',
        expected: "",
        observed: "",
        at: 10,
      },
      {
        label: 'Under Email: "Introduce un correo electrónico válido."',
        expected: "",
        observed: "",
        at: 16,
      },
    ];
    const lower = "El correo electrónico es obligatorio; introduce un correo electrónico válido.";
    expect(readableObserved(lower)).toBe(lower);
    expect(readableObserved(lower, checks)).toBe("");
    expect(readableObserved("Saved; then reloaded", checks)).toBe("Saved; then reloaded");
    const c = tc({
      status: "pass",
      runs: [run({ verdict: "pass", observed: joined, take_attachment_id: "k1" })],
    });
    const res = dom(
      caseListHTML(
        viewInput({ cases: [c], checks: () => ({ state: "ready", checks }) }),
        viewState({ open: new Set([c.key]) }),
      ),
    );
    expect(res.querySelector('[data-tv-result="ok"]')).not.toBeNull();
    expect(res.querySelector("[data-tv-result] .tv-stack > .note")).toBeNull();
  });
});

describe("focus when testing by hand starts", () => {
  it("lands on the first step to tick, else the note, else the panel", () => {
    const steps = tc({ key: "TC-1", status: "blocked", steps: "1. Plug the reader" });
    const bare = tc({ key: "TC-2", status: "blocked" });
    const h: HandState = {
      kind: "device",
      title: "Physical device",
      icon: "smartphone",
      keys: ["TC-1", "TC-2"],
      at: 0,
      ticks: {},
      results: {},
    };
    const withSteps = dom(handRunnerHTML(h, viewInput({ cases: [steps, bare] })));
    expect(handFocusTarget(withSteps)?.dataset.tvTick).toBe("0");
    const noSteps = dom(handRunnerHTML({ ...h, at: 1 }, viewInput({ cases: [steps, bare] })));
    expect(handFocusTarget(noSteps)?.hasAttribute("data-tv-note")).toBe(true);
    const panel = q<HTMLElement>(withSteps, ".tv-hand");
    expect(panel.tabIndex).toBe(-1);
    expect(handFocusTarget(dom("<p></p>"))).toBeNull();
  });
});
