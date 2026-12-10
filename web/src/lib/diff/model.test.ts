import { describe, expect, it } from "vitest";

import {
  buildTree,
  changesTabName,
  defaultProject,
  foldedByDefault,
  orderedFiles,
  parseDiffPref,
  patchRows,
  sortedDirs,
  sparkBoxes,
  styleForMode,
  type DiffFile,
  type DiffProject,
} from "./model";

function file(path: string, over: Partial<DiffFile> = {}): DiffFile {
  return {
    path,
    status: "M",
    added: 1,
    deleted: 1,
    blob: "b-" + path,
    binary: false,
    old_size: 0,
    new_size: 0,
    generated: false,
    locked: false,
    locked_changed: false,
    ...over,
  };
}

function project(id: string, files: DiffFile[], over: Partial<DiffProject> = {}): DiffProject {
  return {
    project_id: id,
    name: id,
    base: { branch: "main", sha: "a".repeat(40) },
    head: { branch: "task-1", sha: "b".repeat(40), at: null },
    on_runner: false,
    from: null,
    from_missing: false,
    from_rebased: false,
    commits: 1,
    added: 0,
    deleted: 0,
    error: null,
    files,
    ...over,
  };
}

describe("buildTree", () => {
  it("squashes single-child folders and sums lines per folder", () => {
    const root = buildTree([
      file("src/app/auth-callback/page.ts", { added: 3, deleted: 1 }),
      file("src/app/auth-callback/page.spec.ts", { added: 2, deleted: 0 }),
      file("README.md", { added: 1, deleted: 4 }),
    ]);
    const dirs = sortedDirs(root);
    expect(dirs.map((d) => d.name)).toEqual(["src/app/auth-callback"]);
    expect([dirs[0].added, dirs[0].deleted]).toEqual([5, 1]);
    expect([root.added, root.deleted]).toEqual([6, 5]);
  });

  it("keeps a folder with files of its own on its own row", () => {
    const root = buildTree([file("a/x.ts"), file("a/b/y.ts")]);
    const [a] = sortedDirs(root);
    expect(a.name).toBe("a");
    expect(sortedDirs(a).map((d) => d.name)).toEqual(["b"]);
  });

  it("orders cards like the tree: folders first, then files, by name", () => {
    const files = [file("z.ts"), file("b/c.ts"), file("a.ts"), file("b/a/d.ts"), file("b/b.ts")];
    expect(orderedFiles(buildTree(files)).map((f) => f.path)).toEqual([
      "b/a/d.ts",
      "b/b.ts",
      "b/c.ts",
      "a.ts",
      "z.ts",
    ]);
  });
});

describe("patchRows", () => {
  it("counts one row per hunk header and per context, added or deleted line", () => {
    const patch = [
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -1,3 +1,3 @@",
      " a",
      "-b",
      "+c",
      "@@ -10,2 +10,3 @@",
      " d",
      "+e",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    expect(patchRows(patch)).toBe(7);
    expect(patchRows("")).toBe(0);
  });
});

describe("foldedByDefault", () => {
  it("opens a locked test that changed after the lock", () => {
    expect(foldedByDefault(file("a", { locked: true, locked_changed: true }))).toBe(false);
  });

  it("folds locked, generated, deleted, binary and omitted files", () => {
    expect(foldedByDefault(file("a"))).toBe(false);
    expect(foldedByDefault(file("a", { locked: true }))).toBe(true);
    expect(foldedByDefault(file("a", { generated: true }))).toBe(true);
    expect(foldedByDefault(file("a", { status: "D" }))).toBe(true);
    expect(foldedByDefault(file("a", { binary: true }))).toBe(true);
    expect(foldedByDefault(file("a", { omitted: "budget" }))).toBe(true);
  });
});

describe("sparkBoxes", () => {
  it("always gives five boxes in proportion", () => {
    expect(sparkBoxes(1347, 1048)).toEqual(["a", "a", "a", "d", "d"]);
    expect(sparkBoxes(10, 0)).toEqual(["a", "a", "a", "a", "a"]);
    expect(sparkBoxes(0, 0)).toEqual(["", "", "", "", ""]);
  });
});

describe("parseDiffPref", () => {
  it("defaults to unified on junk", () => {
    expect(parseDiffPref(null)).toEqual({ style: "unified" });
    expect(parseDiffPref({ style: "x" })).toEqual({ style: "unified" });
    expect(parseDiffPref("split")).toEqual({ style: "unified" });
    expect(parseDiffPref({ style: "split" })).toEqual({ style: "split" });
  });
});

describe("styleForMode", () => {
  it("opens the drawer unified and the expanded drawer with the remembered style", () => {
    expect(styleForMode(null, false, "split")).toEqual({ style: "unified", expanded: false });
    expect(styleForMode(null, true, "split")).toEqual({ style: "split", expanded: true });
  });

  // Opening Cambios in the drawer and then expanding it kept Unificado.
  it("applies the remembered style when the drawer expands after the tab opened", () => {
    const drawer = styleForMode(null, false, "split");
    expect(styleForMode(drawer, true, "split")).toEqual({ style: "split", expanded: true });
    expect(styleForMode({ style: "split", expanded: true }, false, "split")).toEqual({
      style: "unified",
      expanded: false,
    });
  });

  it("keeps a style picked in the tab while the mode stays", () => {
    const picked = { style: "split" as const, expanded: false };
    expect(styleForMode(picked, false, "unified")).toBe(picked);
  });
});

describe("defaultProject", () => {
  it("opens on the first project with files", () => {
    const r = { projects: [project("p1", []), project("p2", [file("a")])] };
    expect(defaultProject(r)).toBe("p2");
    expect(defaultProject({ projects: [project("p1", [])] })).toBe("p1");
    expect(defaultProject({ projects: [] })).toBe("");
  });
});

describe("changesTabName", () => {
  it("names the count only above zero", () => {
    expect(changesTabName(0)).not.toMatch(/0/);
    expect(changesTabName(3)).toMatch(/3/);
  });
});
