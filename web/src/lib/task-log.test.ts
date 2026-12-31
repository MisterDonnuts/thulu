import { describe, expect, it } from "vitest";

import eventsGo from "../../../internal/task/events.go?raw";
import { EVENT_KIND, taskLog, type RawTaskEvent } from "./task-log";

const ev = (id: string, kind: string, over: Partial<RawTaskEvent> = {}): RawTaskEvent => ({
  id,
  kind,
  actor: "octopus",
  created_at: `2026-12-27T10:0${id}:00Z`,
  ...over,
});
const build = (events: RawTaskEvent[], containers: Record<string, string> = {}) =>
  taskLog(events, { containers, text: () => "", stageHTML: (s) => `<i>${s}</i>` });

describe("event names", () => {
  it("has a name for every kind the daemon records", () => {
    const kinds = [...eventsGo.matchAll(/EventKind = "([a-z_]+)"/g)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThan(50);
    expect(kinds.filter((k) => !(k in EVENT_KIND))).toEqual([]);
  });
});

describe("taskLog", () => {
  it("puts the newest first and names a kind it does not know by its identifier", () => {
    const { entries } = build([ev("1", "task_created"), ev("2", "brand_new_kind")]);
    expect(entries.map((e) => e.key)).toEqual(["2", "1"]);
    expect(entries[0].title).toBe("brand_new_kind");
    expect(entries[1].title).not.toBe("task_created");
  });

  it("offers the logs of a run once its container is known", () => {
    const run = ev("1", "agent_run_started", {
      payload: { instance_id: "dev-1", stage: "dev", agent: "acme-dev" },
    });
    expect(build([run]).items.get("1")?.opens).toBe("");
    const { entries, items } = build([run], { "dev-1": "c0ffee" });
    expect(items.get("1")).toMatchObject({
      opens: "logs",
      instanceID: "dev-1",
      containerID: "c0ffee",
    });
    expect(entries[0].bodyHTML).toContain('data-event-panel="1"');
    expect(entries[0].actionsHTML).toContain('data-event-open="1"');
    expect(entries[0].badgeHTML).toContain("<i>dev</i>");
  });

  it("names the agent once when it is also who acted", () => {
    const { entries } = build([
      ev("1", "agent_run_started", { actor: "agent:acme-dev", payload: { agent: "acme-dev" } }),
      ev("2", "agent_prompt", { payload: { agent: "acme-dev" } }),
    ]);
    expect(entries[1].meta).toBeUndefined();
    expect(entries[0].meta).toBeTruthy();
    expect(entries[1].badgeHTML).toContain("acme-dev");
  });

  it("shows how a run ended", () => {
    const { entries } = build([ev("1", "agent_run_finished", { payload: { exit: 137 } })]);
    expect(entries[0].badgeHTML).toContain("137");
  });

  it("offers the prompt without drawing it", () => {
    const { entries, items } = build([
      ev("1", "agent_prompt", { payload: { prompt: "do the thing" } }),
    ]);
    expect(items.get("1")).toMatchObject({ opens: "prompt", prompt: "do the thing" });
    expect(entries[0].bodyHTML).not.toContain("do the thing");
  });

  it("folds events that say the same, never two runs or two different texts", () => {
    const { entries } = build([
      ev("1", "run_queued", { summary: "waiting for a slot" }),
      ev("2", "run_queued", { summary: "waiting for a slot" }),
      ev("3", "run_queued", { summary: "waiting for memory" }),
      ev("4", "agent_run_started"),
    ]);
    const [run, memory, b, a] = entries.map((e) => e.same);
    expect(run).toBeUndefined();
    expect(a).toBe(b);
    expect(memory).not.toBe(b);
  });

  it("escapes what an agent wrote", () => {
    const { entries } = build([
      ev("1", "agent_prompt", { summary: "<img src=x>", payload: { prompt: "p" } }),
    ]);
    expect(entries[0].bodyHTML).not.toContain("<img");
  });
});
