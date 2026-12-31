import { describe, expect, it } from "vitest";

import { driveText, emptyDrive, handOf, reduceDrive, tallyOf, type Drive } from "./drive-feed";

const run = (events: object[]): Drive => events.reduce<Drive>(reduceDrive, emptyDrive());

const box = { x: 1, y: 2, width: 3, height: 4 };

describe("reduceDrive", () => {
  it("names the part in course, without its number", () => {
    const d = run([
      { state: "started" },
      {
        state: "parts",
        parts: [
          { text: "1. Open the show.", done: true },
          { text: "2) Play it.", done: false },
        ],
      },
    ]);
    expect(driveText(d, "Ana")).toBe("Play it");
    expect(handOf(d)).toBe("executor");
  });

  it("gives the next action to whoever settled the doubt, then back to the executor", () => {
    const asked = run([
      { state: "started" },
      { state: "paused", kind: "help", choices: [{ id: "a", name: "Play", box }, { id: "b" }] },
    ]);
    expect(asked.doubt?.choices).toEqual([{ id: "a", name: "Play", box }]);
    expect(driveText(asked, "Ana")).toBe("The executor is unsure and asks Ana");
    expect(handOf(reduceDrive(asked, { state: "resumed", kind: "help", by: "person" }))).toBe(
      "person",
    );
    expect(handOf(reduceDrive(asked, { state: "resumed", kind: "help" }))).toBe("tester");
    expect(handOf(reduceDrive(asked, { state: "resumed", kind: "checkpoint" }))).toBe("executor");
  });

  it("tells a check of a part, the final click and a missing value apart", () => {
    const text = (d: object) => driveText(run([{ state: "started" }, d]), "Ana");
    expect(text({ state: "paused", kind: "checkpoint", part: { text: "1. Open the show" } })).toBe(
      "Ana is checking: Open the show",
    );
    expect(text({ state: "paused", kind: "commit" })).toBe(
      "Ana is checking everything before the final click",
    );
    expect(text({ state: "paused", kind: "help", need: "value" })).toBe(
      "A value is missing: Ana is finding it",
    );
    expect(text({ state: "ended", result: "stuck" })).toBe(
      "The executor got stuck: Ana is looking at the page",
    );
  });

  it("ignores an event it does not know", () => {
    const d = run([{ state: "started" }]);
    expect(reduceDrive(d, { state: "later" })).toBe(d);
    expect(reduceDrive(d, null)).toBe(d);
  });
});

describe("tallyOf", () => {
  it("says nothing when an action was filmed before the page opened", () => {
    const hands = new Map([[1, "executor" as const]]);
    expect(tallyOf([1], hands)).toEqual({ executor: 1, tester: 0, person: 0 });
    expect(tallyOf([1, 2], hands)).toBeNull();
  });
});
