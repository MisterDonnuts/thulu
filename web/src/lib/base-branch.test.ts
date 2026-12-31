import { describe, expect, it } from "vitest";
import {
  baseBranchOf,
  baseIsLocked,
  baseRowsHTML,
  baseValueHTML,
  branchItems,
  chosenBases,
  taskBaseProjects,
  typedBranchLabel,
} from "./base-branch";

const api = { id: "p1", name: "api", default_branch: "main" };
const web = { id: "p2", name: "web", default_branch: "develop", source: "runner" };

describe("base branch of a task", () => {
  const task = { project_ids: ["p2", "gone", "p1"], base_branches: { p1: "release/1.3" } };

  it("is the task's own or the project's default", () => {
    expect(baseBranchOf(task, api)).toBe("release/1.3");
    expect(baseBranchOf(task, web)).toBe("develop");
    expect(baseBranchOf(null, undefined)).toBe("main");
    expect(taskBaseProjects(task, [api, web]).map((p) => p.id)).toEqual(["p2", "p1"]);
  });

  it("names the project only when there are several, and escapes the branch", () => {
    expect(baseValueHTML(task, [api])).toBe("<span><code>release/1.3</code></span>");
    expect(baseValueHTML(task, [web, api])).toContain("web: <code>develop</code>");
    expect(baseValueHTML({ base_branches: { p1: "<b>" } }, [api])).toContain("&lt;b&gt;");
  });

  it("locks once the project has code of the task", () => {
    expect(baseIsLocked({ worktree_paths: { p1: "/w" } }, api)).toBe(true);
    expect(baseIsLocked({ worktree_paths: { p2: "/w" }, branch_name: "task-1" }, api)).toBe(false);
    expect(baseIsLocked({ pr_urls: { p1: "u" } }, api)).toBe(true);
    expect(baseIsLocked({ pr_urls: { p1: "u" }, merge_shas: { p1: "abc" } }, api)).toBe(false);
    expect(baseIsLocked({ branch_name: "task-1" }, web)).toBe(true);
    expect(baseIsLocked({}, web)).toBe(false);
    expect(baseIsLocked({ parent_id: "t" }, api)).toBe(true);
  });
});

describe("picking a branch", () => {
  it("lists the default first, once, and marks the current one", () => {
    const items = branchItems(["dev", "main", "release/1.3"], {
      default: "main",
      current: "release/1.3",
      query: "",
    });
    expect(items.map((i) => i.value)).toEqual(["main", "release/1.3", "dev"]);
    expect(items.filter((i) => i.selected).map((i) => i.value)).toEqual(["release/1.3"]);
    expect(items[0].hint).toBeTruthy();
  });

  it("filters before it cuts a long list", () => {
    const many = Array.from({ length: 300 }, (_, i) => `feature/${i}`);
    const look = { default: "main", current: "main" };
    expect(branchItems(many, { ...look, query: "" })).toHaveLength(50);
    expect(branchItems(many, { ...look, query: "FEATURE/299" }).map((i) => i.value)).toEqual([
      "feature/299",
    ]);
  });

  it("offers what was typed only when the list lacks it", () => {
    const items = branchItems(["dev"], { default: "main", current: "main", query: "dev" });
    expect(typedBranchLabel("dev", items)).toBeNull();
    expect(typedBranchLabel("two words", items)).toBeNull();
    expect(typedBranchLabel(" ", items)).toBeNull();
    expect(typedBranchLabel("task-abc", items)).toContain("task-abc");
  });

  it("sends only what differs from each default", () => {
    const chosen = new Map([
      ["p1", "release/1.3"],
      ["p2", "develop"],
      ["p9", "x"],
    ]);
    expect(chosenBases([api, web], chosen)).toEqual({ p1: "release/1.3" });
    expect(chosenBases([web], chosen)).toBeUndefined();
    expect(baseRowsHTML([api, web], chosen).match(/data-prop=/g)).toHaveLength(2);
  });
});
