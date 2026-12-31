import { describe, expect, it } from "vitest";
import { PendingFiles, unsentText } from "./task-composer";

describe("unsentText", () => {
  it("empties the box, or keeps what was added while the comment was on its way", () => {
    expect(unsentText("looks good\n", "looks good")).toBe("");
    expect(unsentText("looks good\nand one more thing", "looks good")).toBe("and one more thing");
    expect(unsentText("something else", "looks good")).toBe("something else");
    expect(unsentText("text for later", "")).toBe("text for later");
  });
});

describe("PendingFiles", () => {
  it("keeps a late upload with its own task", () => {
    const files = new PendingFiles<{ id: string }>();
    files.add("a", { id: "1" });
    files.add("b", { id: "2" });
    files.add("a", { id: "3" });
    files.drop("a", ["1"]);
    expect(files.of("a")).toEqual([{ id: "3" }]);
    expect(files.of("b")).toEqual([{ id: "2" }]);
    files.drop("a", ["3"]);
    expect(files.of("a")).toEqual([]);
  });
});
