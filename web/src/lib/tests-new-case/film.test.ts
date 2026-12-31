import { describe, expect, it } from "vitest";

import { entriesOf, type CaseModel } from "./case-model";
import { filmMark, reduceFilm, type Film } from "./film";
import { markOf, scriptHTML, type BarState } from "./live";

const play = (events: Array<[string, unknown]>): Film | null =>
  events.reduce<Film | null>((f, [e, d]) => reduceFilm(f, e, d), null);

const model: CaseModel = {
  title: "Menu",
  steps: [
    { index: 1, label: "Open", kind: "goto", dropped: false, at: [0, 1] },
    { index: 2, label: "Open the menu", kind: "click", dropped: false, at: [2, 3] },
    { index: 3, label: "Sign in", kind: "click", dropped: false, at: [4, 5] },
  ],
  checks: [
    { index: 1, step: 1, label: "Heading", pass: true, at: 1 },
    { index: 2, step: 2, label: "Menu shows", pass: true, at: 3 },
    { index: 3, step: 3, label: "Greets me", pass: true, at: 5 },
  ],
  doing: null,
  filming: false,
};

describe("a run without the agent, followed by take step", () => {
  const film = play([
    ["film", { state: "started", total: 6 }],
    ["film_step", { index: 1, total: 6, label: "Open", at: 0 }],
    ["film_result", { at: 0, ok: true }],
    ["film_step", { index: 2, total: 6, label: "Heading", at: 1 }],
    ["film_result", { at: 1, ok: true }],
    ["film_step", { index: 3, total: 6, label: "Open the menu", at: 2 }],
    ["film_waiting", { at: 2 }],
  ]);

  it("marks what played, what plays now and what has not, ignoring the last run's results", () => {
    expect(film?.waiting).toBe(true);
    const s: BarState = { kind: "replaying", film };
    const list = entriesOf(model);
    expect(list.map((e, i) => [e.label, markOf(e, i, list, s)])).toEqual([
      ["Open", "ok"],
      ["Heading", "ok"],
      ["Open the menu", "now"],
      ["Menu shows", "todo"],
      ["Sign in", "todo"],
      ["Greets me", "todo"],
    ]);
  });

  it("paints a failed step red, and once the run stops the rest stays not run", () => {
    const stopped = play([
      ["film_result", { at: 2, ok: false, results: { 0: true, 1: true, 2: false } }],
      ["film", { state: "ended" }],
    ]);
    expect(stopped?.ended).toBe(true);
    expect([0, 1, 2, 3, 4].map((at) => filmMark(stopped as Film, at))).toEqual([
      "ok",
      "ok",
      "bad",
      "todo",
      "todo",
    ]);
    const html = scriptHTML(entriesOf(model), { kind: "replaying", film: stopped }, "");
    expect(html).toContain('data-state="bad"');
    expect(html.match(/data-state="pending"/g)).toHaveLength(3);
  });

  it("a wait said for another step changes nothing", () => {
    expect(reduceFilm(film, "film_waiting", { at: 7 })).toBe(film);
  });
});

describe("after a run that stopped", () => {
  it("names the failed step and the ones that never ran", () => {
    const m: CaseModel = {
      ...model,
      steps: model.steps.map((s, i) => ({ ...s, failed: i === 1, notRun: i === 2 })),
      checks: model.checks.map((c, i) => ({ ...c, pass: i === 0 ? true : null, notRun: i > 0 })),
    };
    const list = entriesOf(m);
    const s: BarState = { kind: "failed", reason: "" };
    expect(list.map((e, i) => markOf(e, i, list, s))).toEqual([
      "done",
      "done",
      "bad",
      "skip",
      "skip",
      "skip",
    ]);
  });
});
