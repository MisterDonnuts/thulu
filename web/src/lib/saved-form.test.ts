import { describe, expect, it } from "vitest";

import { savedForm } from "./saved-form";

describe("savedForm", () => {
  it("is not ready, nor dirty, until the server's values are on screen", () => {
    const values = { max: "3" };
    const f = savedForm(() => values);
    values.max = "4";
    expect([f.ready(), f.dirty()]).toEqual([false, false]);
    f.mark();
    expect([f.ready(), f.dirty()]).toEqual([true, false]);
  });

  it("is dirty while a value differs, and clean again when it goes back", () => {
    const values = { max: "3" };
    const f = savedForm(() => values);
    f.mark();
    values.max = "4";
    expect(f.dirty()).toBe(true);
    values.max = "3";
    expect(f.dirty()).toBe(false);
  });

  it("stays dirty when something was typed while the save was on its way", () => {
    const values = { max: "4" };
    const f = savedForm(() => ({ ...values }));
    f.mark({ max: "3" });
    const sent = { ...values };
    values.max = "5";
    f.mark(sent);
    expect(f.dirty()).toBe(true);
  });
});
