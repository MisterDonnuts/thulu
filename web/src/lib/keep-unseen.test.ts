import { describe, expect, it } from "vitest";
import { keepUnseenGrants, keepUnseenValues, onlyKeys, withSaved } from "./keep-unseen";

describe("keepUnseenGrants", () => {
  const stored = { dev: ["deploy", "seed"], qa: ["seed"] };

  it("keeps every skill when the list of skills did not load", () => {
    expect(keepUnseenGrants(stored, [], [])).toEqual(stored);
  });

  it("keeps a skill the list no longer has and drops the one unticked", () => {
    const shown = [
      { stage: "dev", name: "seed", on: false },
      { stage: "dev", name: "lint", on: true },
      { stage: "qa", name: "seed", on: true },
      { stage: "qa", name: "lint", on: false },
    ];
    expect(keepUnseenGrants(stored, shown, [])).toEqual({
      dev: ["deploy", "lint"],
      qa: ["seed"],
    });
  });

  it("drops what a stage had once the stage is unticked", () => {
    const shown = [{ stage: "dev", name: "seed", on: true }];
    expect(keepUnseenGrants(stored, shown, ["dev"])).toEqual({ qa: ["seed"] });
  });

  it("returns the same text for the same grants, whatever order they were ticked in", () => {
    const shown = [
      { stage: "qa", name: "seed", on: true },
      { stage: "dev", name: "seed", on: true },
      { stage: "dev", name: "deploy", on: true },
    ];
    expect(JSON.stringify(keepUnseenGrants(stored, shown, []))).toBe(JSON.stringify(stored));
  });

  it("leaves no empty stage behind", () => {
    const shown = [{ stage: "qa", name: "seed", on: false }];
    expect(keepUnseenGrants({ qa: ["seed"] }, shown, [])).toEqual({});
  });
});

describe("keepUnseenValues", () => {
  it("keeps the turns of stages with no field on screen", () => {
    expect(keepUnseenValues({ dev: "40", qa: "10" }, { chat: "5" })).toEqual({
      dev: "40",
      qa: "10",
      chat: "5",
    });
  });

  it("drops a value whose field was emptied", () => {
    expect(keepUnseenValues({ dev: "40", qa: "10" }, { dev: undefined })).toEqual({ qa: "10" });
  });

  it("keeps the priorities of another workspace's columns", () => {
    expect(keepUnseenValues({ dev: 5, other_ws: 9 }, { dev: 7, review: 0 })).toEqual({
      dev: 7,
      other_ws: 9,
      review: 0,
    });
  });
});

describe("onlyKeys", () => {
  it("takes the stages asked for", () => {
    expect(onlyKeys({ dev: "5", qa: "3" }, ["qa"])).toEqual({ qa: "3" });
    expect(onlyKeys(undefined, ["qa"])).toEqual({});
  });
});

describe("withSaved", () => {
  const choices = [{ value: "", label: "Default" }];

  it("lists the saved choice when the read left it out", () => {
    const out = withSaved(choices, "codex");
    expect(out.map((c) => c.value)).toEqual(["", "codex"]);
    expect(out[1].label).toContain("codex");
    expect(withSaved(choices, "c1", "GitHub bot")[1].label).toBe("GitHub bot");
  });

  it("adds nothing when it is listed, or when nothing is saved", () => {
    const listed = [...choices, { value: "codex", label: "Codex" }];
    expect(withSaved(listed, "codex")).toEqual(listed);
    expect(withSaved(choices, "")).toEqual(choices);
  });
});
