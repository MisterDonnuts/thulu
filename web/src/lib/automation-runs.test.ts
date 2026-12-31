// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { runBodyHTML, runEntry, type Run } from "./automation-runs";

const run = (over: Partial<Run> = {}): Run => ({
  id: "r1",
  status: "success",
  trigger: "schedule",
  started_at: "2026-12-28T10:00:00Z",
  finished_at: "2026-12-28T10:00:04Z",
  agent_runs: 2,
  items_emitted: 0,
  ...over,
});
function dom(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("runEntry", () => {
  it("tells what the run was, how long it took and how many agents it started", () => {
    const e = runEntry(run());
    expect([e.key, e.at, e.title]).toEqual(["r1", "2026-12-28T10:00:00Z", "schedule"]);
    expect(dom(e.badgeHTML ?? "").textContent).toBe("success");
    expect(e.meta).toMatch(/4.*s · 2 agent runs/);
    expect([e.detail, e.actionsHTML, e.same]).toEqual([undefined, undefined, undefined]);
  });

  it("offers Cancel only while it runs", () => {
    const e = runEntry(run({ status: "running", finished_at: undefined, agent_runs: 0 }));
    expect(dom(e.actionsHTML ?? "").querySelector("[data-run-cancel]")).not.toBeNull();
    expect(e.meta).toBeUndefined();
  });

  it("folds skips in a row for the same reason, and never two real runs", () => {
    const skip = run({ status: "skipped", reason: "another run is going" });
    expect(runEntry(skip).same).toBe(runEntry({ ...skip, id: "r2" }).same);
    expect(runEntry(skip).detail).toBe("another run is going");
    expect(runEntry(run()).same).toBeUndefined();
  });
});

describe("runBodyHTML", () => {
  const step = {
    id: "s1",
    seq: 1,
    step_id: "ticket",
    kind: "task",
    status: "failed",
    started_at: "",
    error: "<b>boom</b>",
  };

  it("says loading until the steps arrive, then shows them escaped", () => {
    expect(runBodyHTML(run())).toContain("Loading");
    const el = dom(runBodyHTML(run({ steps: [step], error: "stopped at ticket" })));
    expect(el.querySelector(".run-log")?.textContent).toContain("stopped at ticket");
    expect(el.querySelector(".cell-code")?.textContent).toBe("ticket · task");
    expect(el.querySelector(".step-log")?.innerHTML).not.toContain("<b>");
    expect(dom(runBodyHTML(run({ steps: [] }))).textContent).toBe("No step ran.");
  });

  it("offers Retry when the steps did not load, and drops it once they are there", () => {
    const failed = new Error("HTTP 500");
    expect(dom(runBodyHTML(run(), failed)).querySelector("[data-load-retry]")).not.toBeNull();
    expect(dom(runBodyHTML(run({ steps: [] }), failed)).textContent).toBe("No step ran.");
  });
});
