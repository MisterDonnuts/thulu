// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { applyIndeterminate, Selection } from "./selection";

describe("Selection", () => {
  it("toggles single rows and reports each change", () => {
    const changed = vi.fn();
    const s = new Selection(changed);
    s.toggle("a");
    s.toggle("b");
    s.toggle("a");
    expect(s.ids()).toEqual(["b"]);
    expect(s.size).toBe(1);
    expect(s.has("b")).toBe(true);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("reads a group as all, some or none over its visible ids", () => {
    const s = new Selection(vi.fn());
    expect(s.groupState(["a", "b"])).toBe("none");
    s.toggle("a");
    expect(s.groupState(["a", "b"])).toBe("some");
    s.toggle("b");
    expect(s.groupState(["a", "b"])).toBe("all");
    expect(s.groupState([])).toBe("none");
  });

  it("adds only the missing ids of a group, and takes a full group out", () => {
    const s = new Selection(vi.fn());
    s.toggle("hidden");
    s.toggle("a");
    s.toggleGroup(["a", "b", "c"]);
    expect(s.ids().sort()).toEqual(["a", "b", "c", "hidden"]);
    s.toggleGroup(["a", "b", "c"]);
    expect(s.ids()).toEqual(["hidden"]);
  });

  it("does not report a clear that changes nothing", () => {
    const changed = vi.fn();
    const s = new Selection(changed);
    s.clear();
    expect(changed).not.toHaveBeenCalled();
    s.toggle("a");
    s.clear();
    expect(s.size).toBe(0);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe("applyIndeterminate", () => {
  it("marks the boxes drawn as some", () => {
    document.body.innerHTML =
      '<input type="checkbox" id="g1" data-tp-ind><input type="checkbox" id="g2">';
    applyIndeterminate(document.body);
    expect((document.getElementById("g1") as HTMLInputElement).indeterminate).toBe(true);
    expect((document.getElementById("g2") as HTMLInputElement).indeterminate).toBe(false);
  });
});
