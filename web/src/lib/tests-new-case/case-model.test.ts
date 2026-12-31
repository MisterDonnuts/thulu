import { describe, expect, it } from "vitest";

import type { CasePage } from "../tests-api";
import {
  checksOf,
  emptyModel,
  entriesOf,
  modelFromPage,
  reduce,
  type CaseModel,
} from "./case-model";

const run = (events: Array<[string, unknown]>, from: CaseModel = emptyModel()) =>
  events.reduce((m, [e, d]) => reduce(m, e, d), from);

describe("reduce", () => {
  it("rebuilds the take from a snapshot, then adds the steps that follow", () => {
    const m = run([
      [
        "snapshot",
        {
          session_id: "s1",
          take: {
            title: "Dark mode off",
            steps: [{ index: 1, kind: "goto", label: "Open the app", dropped: false }],
            checks: [],
          },
        },
      ],
      ["step", { index: 2, kind: "click", label: "Open Settings", dropped: false }],
    ]);
    expect(m.title).toBe("Dark mode off");
    expect(m.filming).toBe(true);
    expect(m.steps.map((s) => s.label)).toEqual(["Open the app", "Open Settings"]);
  });

  it("strikes out a dropped step and keeps it in place", () => {
    const m = run([
      ["take", { state: "started", title: "" }],
      ["step", { index: 1, kind: "goto", label: "Open the app" }],
      ["step", { index: 2, kind: "click", label: "Open Profile" }],
      ["step", { index: 3, kind: "click", label: "Open Settings" }],
      ["step_dropped", { index: 2, reason: "wrong place" }],
    ]);
    expect(m.steps.map((s) => [s.label, s.dropped])).toEqual([
      ["Open the app", false],
      ["Open Profile", true],
      ["Open Settings", false],
    ]);
  });

  it("attaches each check to the step it follows", () => {
    const m = run([
      ["take", { state: "started", title: "" }],
      ["step", { index: 1, kind: "click", label: "Turn dark mode off" }],
      ["check", { index: 2, step: 1, label: "The app is light", pass: true }],
      ["check", { index: 3, step: 1, label: "The switch is off", pass: false }],
    ]);
    expect(checksOf(m, 1).map((c) => [c.label, c.pass])).toEqual([
      ["The app is light", true],
      ["The switch is off", false],
    ]);
  });

  it("shows a step on camera until it lands or fails", () => {
    let m = run([
      ["take", { state: "started", title: "" }],
      ["step_start", { index: 1, kind: "click", label: "Open the menu", in_take: true }],
    ]);
    expect(m.doing?.label).toBe("Open the menu");
    m = reduce(m, "step", { index: 1, kind: "click", label: "Open the menu" });
    expect(m.doing).toBeNull();
    m = reduce(m, "step_start", { index: 2, label: "Tap Save", in_take: true });
    m = reduce(m, "step_failed", { index: 2, error: "not found" });
    expect(m.doing).toBeNull();
    expect(m.steps).toHaveLength(1);
  });

  it("starts over on a new take and empties on a discarded one", () => {
    const m = run([
      ["take", { state: "started", title: "First" }],
      ["step", { index: 1, kind: "goto", label: "Open" }],
      ["take", { state: "started", title: "Second" }],
    ]);
    expect(m.title).toBe("Second");
    expect(m.steps).toHaveLength(0);
    expect(reduce(m, "take", { state: "discarded" })).toEqual(emptyModel());
  });

  it("ignores events it does not know", () => {
    const m = emptyModel();
    expect(reduce(m, "frame", "abc")).toBe(m);
  });
});

describe("modelFromPage", () => {
  it("numbers the saved take's steps from 1 and keeps their checks", () => {
    const page = {
      case: { title: "Dark mode off" },
      selected: null,
      steps: [
        { index: 0, kind: "goto", label: "Open the app", shot_artifact_ids: [], checks: [] },
        {
          index: 1,
          kind: "click",
          label: "Turn it off",
          shot_artifact_ids: ["s2"],
          checks: [{ label: "The app is light", pass: null }],
        },
      ],
    } as unknown as CasePage;
    const m = modelFromPage(page);
    expect(m.title).toBe("Dark mode off");
    expect(m.steps.map((s) => s.index)).toEqual([1, 2]);
    expect(checksOf(m, 2).map((c) => c.label)).toEqual(["The app is light"]);
  });
});

describe("entriesOf", () => {
  it("numbers the actions that stay, puts each check after its action and the one in course last", () => {
    const m = [
      ["step", { index: 1, label: "Open", kind: "goto" }],
      ["step", { index: 2, label: "Typo", kind: "click" }],
      ["step_dropped", { index: 2 }],
      ["step", { index: 3, label: "Play", kind: "click" }],
      ["check", { index: 4, step: 1, label: "Lists episodes", ok: true }],
      ["step_start", { index: 5, label: "Pause", kind: "click", in_take: true }],
    ].reduce((acc, [name, data]) => reduce(acc, name as string, data), emptyModel());
    expect(entriesOf(m).map((e) => [e.kind, e.n, e.label, e.dropped, e.doing])).toEqual([
      ["step", 1, "Open", false, false],
      ["check", 0, "Lists episodes", false, false],
      ["step", 0, "Typo", true, false],
      ["step", 2, "Play", false, false],
      ["step", 3, "Pause", false, true],
    ]);
  });
});
