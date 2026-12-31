import { describe, expect, it } from "vitest";

import { deltaHTML, type DeltaBox, type DeltaSize } from "./delta";

describe("deltaHTML", () => {
  it("writes what is added, what is taken away and the share of each", () => {
    expect(
      deltaHTML({ added: "+1", deleted: "−2", size: "md", boxes: ["added", "none"], cls: "x" }),
    ).toBe(
      '<span class="delta delta-md x"><span class="delta-added">+1</span>' +
        '<span class="delta-deleted">−2</span><span class="delta-boxes" aria-hidden="true">' +
        '<i data-box="added"></i><i data-box="none"></i></span></span>',
    );
  });

  it("leaves out an empty side and escapes the text", () => {
    expect(deltaHTML({ added: "<1>", deleted: "" })).toBe(
      '<span class="delta"><span class="delta-added">&lt;1&gt;</span></span>',
    );
  });

  it("refuses a size or a box it does not draw", () => {
    expect(() => deltaHTML({ size: "xl" as DeltaSize })).toThrow(/no size/);
    expect(() => deltaHTML({ boxes: ["moved" as DeltaBox] })).toThrow(/no box/);
  });
});
