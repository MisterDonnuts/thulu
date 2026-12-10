import { describe, expect, it } from "vitest";

import { SeenFiles, seenKey } from "./seen";

function memStore() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe("SeenFiles", () => {
  it("keeps a mark only while the blob is the one marked", () => {
    const store = memStore();
    const s = new SeenFiles("t1", store);
    s.set({ path: "a.ts", blob: "b1" }, true);
    expect(s.isSeen({ path: "a.ts", blob: "b1" })).toBe(true);
    expect(s.isSeen({ path: "a.ts", blob: "b2" })).toBe(false);
    const again = new SeenFiles("t1", store);
    expect(again.isSeen({ path: "a.ts", blob: "b1" })).toBe(true);
    expect(JSON.parse(store.m.get(seenKey("t1")) ?? "null")).toEqual({ "a.ts": "b1" });
  });

  it("unmarks and counts", () => {
    const s = new SeenFiles("t1", memStore());
    const files = [
      { path: "a", blob: "1" },
      { path: "b", blob: "2" },
    ];
    s.set(files[0], true);
    s.set(files[1], true);
    s.set(files[1], false);
    expect(s.count(files)).toBe(1);
  });

  it("swallows storage errors", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    const s = new SeenFiles("t1", broken);
    expect(() => s.set({ path: "a", blob: "1" }, true)).not.toThrow();
    expect(s.isSeen({ path: "a", blob: "1" })).toBe(true);
    const junk = memStore();
    junk.m.set(seenKey("t2"), "[1,2]");
    expect(new SeenFiles("t2", junk).count([{ path: "0", blob: "1" }])).toBe(0);
  });
});
