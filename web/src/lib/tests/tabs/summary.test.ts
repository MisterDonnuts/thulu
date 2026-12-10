// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { NOW, STAGING, librarySummary, square, tasksSummary } from "../fixtures.test";
import type { LibrarySummary, Summary } from "../../tests-api";
import {
  failingPanelHTML,
  metricsHTML,
  roundTip,
  runsPanelHTML,
  summaryHTML,
  taskRowHTML,
  blockedKinds,
  breakEnvs,
  keyAndTitle,
  libraryRowHTML,
  todoOf,
  todoPanelHTML,
} from "./summary";

const v = { projectId: "p1", tasksWithTests: 8, now: NOW };
const text = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d.textContent.replace(/\s+/g, " ").trim();
};

describe("Resumen with a library", () => {
  const s = librarySummary();

  it("shows the three library metrics", () => {
    const m = text(metricsHTML(s, v));
    expect(m).toContain("97%");
    // The rate counts every library run of the project, Correr ahora with no collection too.
    expect(m).toContain("Cases that passed over library cases run in this project.");
    expect(m).toContain("4 of 5");
    expect(m).toContain("1 reached Staging: Smoke on 11/28.");
    expect(m).toContain("3 of 4");
    expect(m).toContain("Downloads is missing.");
  });

  it("draws one row per collection and environment, linking to its runs", () => {
    const html = runsPanelHTML(s, v);
    expect(html).toContain(
      'href="/tests/?project=p1&amp;tab=runs&amp;collection_id=c1&amp;environment_id=e1"',
    );
    expect(html).toContain("tp-sq-bad");
    expect(text(html)).toContain("Has not run yet");
    expect(html).toContain('aria-label="Runs of Smoke on Staging, newest on the right"');
  });

  it("gives each failing case the action the API picked", () => {
    const html = failingPanelHTML(s, v);
    expect(html).toContain("#case-EV-14/r9");
    expect(text(html)).toContain("Watch video");
    expect(text(html)).toContain("blocked since yesterday: a test account is missing");
    expect(text(html)).toContain("Add account");
  });

  it("turns known notices into to-dos and drops unknown ones", () => {
    expect(todoOf(s.todo[2], s, v)).toBeNull();
    const html = todoPanelHTML(s, v);
    expect(text(html)).toContain("Downloads has no cases");
    expect(text(html)).toContain("4 candidates wait for review");
    expect(text(html)).toContain("From SHOP-3039");
  });

  const withLib = (over: Partial<LibrarySummary>): Summary => ({
    ...s,
    library: s.library && { ...s.library, ...over },
  });

  it("says there is nothing to count before any breakage, not that none escaped", () => {
    const m = text(
      metricsHTML(withLib({ breaks: { stopped: 0, escaped: 0, escaped_last: null } }), v),
    );
    expect(m).toContain("Breakages stopped before merge–No breakages to count yet.");
    expect(m).not.toContain("None reached");
  });

  it("names the project's own environments when none escaped", () => {
    const lib = s.library;
    if (!lib) throw new Error("library");
    const m = text(
      metricsHTML(withLib({ breaks: { stopped: 1, escaped: 0, escaped_last: null } }), v),
    );
    expect(m).toContain("None reached Staging or Production.");
    // A Sandbox never takes a break, and an environment counts once.
    const sandbox = { ...STAGING, id: "sb", label: "Sandbox", kind: "sandbox" as const };
    const rows = [lib.rows[0], { ...lib.rows[0], environment: sandbox }, { ...lib.rows[1] }];
    expect(breakEnvs([...rows, lib.rows[0]]).map((e) => e.label)).toEqual([
      "Staging",
      "Production",
    ]);
    // No collection on any environment yet: no names to give.
    const bare = text(
      metricsHTML(withLib({ rows: [], breaks: { stopped: 1, escaped: 0, escaped_last: null } }), v),
    );
    expect(bare).toContain("None reached an environment after the merge.");
    expect(bare).not.toMatch(/Staging|Production/);
  });

  it("shows a running batch as running, not as a partial pass", () => {
    const lib = s.library;
    if (!lib) throw new Error("library");
    const live = square("ok", 10, { status: "running", passed: 2, total: 6 });
    const row = {
      ...lib.rows[0],
      squares: [...lib.rows[0].squares, live],
      last: live,
    };
    const html = libraryRowHTML(row, v);
    expect(text(html)).toContain("Running");
    expect(text(html)).not.toContain("2/6");
    expect(html).toContain("dot-pulse");
    expect(html).toContain('title="2/6 so far"');
    // Its square lands when it finishes: the strip keeps the three finished batches.
    expect(html.match(/class="tp-sq /g)).toHaveLength(3);
    // The first batch of a pair, still queued: no strip, and the badge says it is on its way.
    const first = square("none", 10, { status: "queued", passed: 0, total: 6 });
    const only = libraryRowHTML({ ...row, squares: [first], last: first }, v);
    expect(only).not.toContain("tp-sq ");
    expect(text(only)).toContain("Running");
    // A finished batch reads as before.
    const done = libraryRowHTML(
      { ...row, squares: [square("ok", 9, { status: "done" })], last: null },
      v,
    );
    expect(text(done)).toContain("6/6");
  });

  it("prompts to mark critical features only inside a project", () => {
    const none = {
      ...s,
      library: s.library && { ...s.library, critical: { total: 0, covered: 0, missing: [] } },
    };
    expect(metricsHTML(none, v)).toContain("tab=library");
    const m = metricsHTML(none, { ...v, projectId: "none" });
    expect(m).not.toContain("tab=library");
    expect(text(m)).toContain("Features belong to a project");
  });
});

describe("Resumen before a library", () => {
  const s = tasksSummary();

  it("shows the plan's numbers and a five-part blocked bar", () => {
    const html = metricsHTML(s, v);
    const m = text(html);
    expect(m).toContain("55 of 105");
    expect(m).toContain("Cases of this project's 8 tasks. 20 waived.");
    expect(m).toContain("5 of 19");
    expect(m).toContain("26");
    expect(m).toContain("Account9");
    expect(m).toContain("Judgment1");
    expect(html.match(/data-tone=/g)?.length).toBe(5);
    expect(html.match(/chart-legend-item/g)?.length).toBe(5);
  });

  it("draws rounds per task and a closed-untested row", () => {
    const html = runsPanelHTML(s, v);
    expect(text(html)).toContain("Test rounds in tasks");
    expect(text(html)).toContain("Closed without running any of its 3 cases");
    expect(text(html)).toContain("untested");
    expect(html).toContain("tp-lgd");
  });

  it("drops the task key from the title and keeps the stage", () => {
    const title = (x: string) => keyAndTitle(x, "SHOP-9001").title;
    expect(title("SHOP-9001: Theme setting")).toBe("Theme setting");
    expect(title("SHOP-9001 - Theme")).toBe("Theme");
    expect(title("SHOP-90012 other")).toBe("SHOP-90012 other");
    expect(title("Theme")).toBe("Theme");
    const row = {
      ...s.tasks.rows[0],
      task_key: "SHOP-9001",
      title: "SHOP-9001: Theme",
      stage_label: "Review",
    };
    const html = taskRowHTML(row, v);
    expect(html).toContain("<span>Theme</span><span>Review</span>");
  });

  it("moves a note after the key onto the key line", () => {
    expect(keyAndTitle("SHOP-3043 (v2): Login on dev.web-app", "SHOP-3043")).toEqual({
      key: "SHOP-3043 (v2)",
      title: "Login on dev.web-app",
    });
    // Parentheses inside the title stay there.
    expect(keyAndTitle("SHOP-3043: Login (beta)", "SHOP-3043")).toEqual({
      key: "SHOP-3043",
      title: "Login (beta)",
    });
    const html = taskRowHTML(
      {
        ...s.tasks.rows[0],
        task_key: "SHOP-3043",
        title: "SHOP-3043 (v2): Login",
        stage_label: "",
      },
      v,
    );
    expect(html).toContain("<b>SHOP-3043 (v2)</b>");
  });

  it("puts the catch-all kind last and gives every kind its own tone and swatch", () => {
    const kinds = blockedKinds([
      { kind: "account", count: 9 },
      { kind: "environment", count: 7 },
      { kind: "other", count: 7 },
      { kind: "device", count: 6 },
      { kind: "weird", count: 2 },
      { kind: "third_party_account", count: 3 },
      { kind: "judgment", count: 1 },
      { kind: "device_x", count: 0 },
    ]);
    expect(kinds.map((k) => k.kind)).toEqual([
      "account",
      "environment",
      "device",
      "third_party_account",
      "judgment",
      "other",
    ]);
    expect(kinds.at(-1)?.count).toBe(9);
    const html = metricsHTML(
      { ...s, tasks: { ...s.tasks, blocked: { total: 35, by_kind: kinds } } },
      v,
    );
    const tones = [...html.matchAll(/data-tone="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(tones).size).toBe(6);
    expect(html.match(/chart-legend-item/g)?.length).toBe(6);
    expect(text(html)).toContain("Other9");
  });

  it("names a round's parts in its tip", () => {
    const r = s.tasks.rows[0].rounds[0];
    expect(roundTip(r, NOW)).toBe("Round 1: 3 passed and 1 failed (12/07 03:00)");
  });

  it("links task failures to the task and says what was missing", () => {
    const html = failingPanelHTML(s, v);
    expect(text(html)).toContain("a device is missing");
    expect(text(html)).toContain("Open the task");
  });

  it("says when there is nothing to do", () => {
    const empty = { ...s, todo: [], tasks: { ...s.tasks, rows: [], failing: [] } };
    const html = summaryHTML(empty, v);
    expect(text(html)).toContain("Nothing pending.");
    expect(text(html)).toContain("Everything that ran passed.");
    expect(text(html)).toContain("No task of this project has test rounds yet.");
  });
});
