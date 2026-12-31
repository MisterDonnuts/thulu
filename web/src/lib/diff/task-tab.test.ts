// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DiffProject, DiffResponse } from "./model";
import { TaskDiffTab, type DiffTask } from "./task-tab";

const project = (id: string): DiffProject => ({
  project_id: id,
  name: id,
  base: { branch: "main", sha: "a".repeat(40) },
  head: { branch: "task", sha: "b".repeat(40), at: null },
  on_runner: false,
  from: null,
  from_missing: false,
  from_rebased: false,
  commits: 1,
  added: 2,
  deleted: 1,
  error: null,
  files: ["src/a.ts", "docs/b.md"].map((path) => ({
    path,
    status: "M",
    added: 1,
    deleted: 0,
    blob: "b",
    binary: true,
    old_size: 0,
    new_size: 0,
    generated: false,
    locked: false,
    locked_changed: false,
  })),
});

const media = { matches: false, addEventListener: () => undefined } as unknown as MediaQueryList;
let pane: HTMLElement;
let tab: TaskDiffTab<DiffTask>;

function control(selector: string): HTMLElement {
  const el = pane.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
}

function press(selector: string): void {
  control(selector).focus();
  control(selector).click();
}

beforeEach(async () => {
  const body = {
    projects: [project("p1"), project("p2")],
    mine: { approval_id: "a", label: "Tests", decided_at: "2026-10-01T10:00:00Z", files: 1 },
  } as unknown as DiffResponse;
  vi.stubGlobal("matchMedia", () => media);
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body))));
  pane = document.createElement("div");
  document.body.append(pane);
  tab = new TaskDiffTab<DiffTask>({
    pane,
    scrollRoot: () => pane,
    expanded: () => false,
    phone: media,
    readOnly: () => false,
    pref: () => ({ style: "unified" }),
    savePref: () => undefined,
    pendingApproval: () => null,
    decide: () => Promise.resolve(),
    onCount: () => undefined,
    stageLabel: (id) => id,
    showTab: () => undefined,
  });
  tab.sync({ id: "t1", project_ids: ["p1", "p2"] });
  tab.show();
  await vi.waitFor(() => control("[data-df-foldall]"));
});

afterEach(() => {
  tab.destroy();
  pane.remove();
  vi.unstubAllGlobals();
});

describe("the Changes tab keeps the focus on the control in use", () => {
  it.each([
    ["a folder", '[data-df-dir="src"]'],
    ["fold all", "[data-df-foldall]"],
    ["a project", '[data-df-project="p2"]'],
  ])("%s", (_name, selector) => {
    press(selector);
    expect(document.activeElement).toBe(control(selector));
  });

  it("the range, also after its answer arrives", async () => {
    const since = 'input[name="df-range"][value="since"]';
    press(since);
    expect(document.activeElement).toBe(control(since));
    await vi.waitFor(() => control("[data-df-foldall]"));
    expect(document.activeElement).toBe(control(since));
  });
});
