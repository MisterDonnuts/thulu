import { describe, expect, it } from "vitest";
import {
  categoriesOf,
  categoryOf,
  cleanCategoryName,
  groupAgents,
  loadFolded,
  moveCategory,
  saveFolded,
} from "./agent-categories";

const cats = categoriesOf({
  categories: [
    { id: "b", name: "Review", position: 1 },
    { id: "a", name: "Build", position: 0 },
    { id: "c", name: "Empty", position: 2 },
  ],
  agents: { dev: "a", reviewer: "b", ghost: "a", stale: "gone" },
});
const agents = [{ name: "dev" }, { name: "reviewer" }, { name: "helper" }, { name: "stale" }];

describe("groupAgents", () => {
  it("lists categories in order, empty ones too, and the rest last", () => {
    const groups = groupAgents(agents, cats, "No category", false);
    expect(groups.map((g) => [g.id, g.items.map((i) => i.name)])).toEqual([
      ["a", ["dev"]],
      ["b", ["reviewer"]],
      ["c", []],
      ["", ["helper", "stale"]],
    ]);
    expect(groups.at(-1)?.name).toBe("No category");
  });

  it("hides the groups a search leaves empty", () => {
    const groups = groupAgents([{ name: "dev" }], cats, "No category", true);
    expect(groups.map((g) => g.id)).toEqual(["a"]);
  });

  it("drops the rest group when every agent is filed", () => {
    const groups = groupAgents([{ name: "dev" }], cats, "No category", false);
    expect(groups.map((g) => g.id)).toEqual(["a", "b", "c"]);
  });
});

describe("categoryOf", () => {
  it("finds an agent's category, and none for a stale id", () => {
    expect(categoryOf(cats, "dev")?.name).toBe("Build");
    expect(categoryOf(cats, "stale")).toBeUndefined();
    expect(categoryOf(cats, "helper")).toBeUndefined();
  });
});

describe("moveCategory", () => {
  it("swaps with the neighbour and refuses past the ends", () => {
    expect(moveCategory(cats.categories, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveCategory(cats.categories, "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveCategory(cats.categories, "a", -1)).toBeNull();
    expect(moveCategory(cats.categories, "c", 1)).toBeNull();
    expect(moveCategory(cats.categories, "x", 1)).toBeNull();
  });
});

describe("cleanCategoryName", () => {
  it("collapses spaces the way the daemon does", () => {
    expect(cleanCategoryName("  Code   review ")).toBe("Code review");
    expect(cleanCategoryName("   ")).toBe("");
  });
});

describe("folded categories", () => {
  it("keeps each workspace's set and survives bad storage", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    saveFolded(storage, "ws1", new Set(["a"]));
    saveFolded(storage, "ws2", new Set(["b", ""]));
    expect([...loadFolded(storage, "ws1")]).toEqual(["a"]);
    expect([...loadFolded(storage, "ws2")]).toEqual(["b", ""]);
    mem.set("agents.folded-categories", "{not json");
    expect(loadFolded(storage, "ws1").size).toBe(0);
    expect(loadFolded(undefined, "ws1").size).toBe(0);
  });
});
