import { describe, expect, it } from "vitest";

import { families } from "../scripts/ui-guard.mjs";
import { EXAMPLES } from "./examples";

const src = new URL("../src", import.meta.url).pathname;

describe("gallery", () => {
  it("shows every family of the library", () => {
    const shown = Object.keys(EXAMPLES);
    expect(families(src).filter((f: string) => !shown.includes(f))).toEqual([]);
  });

  it("draws something in every example", () => {
    for (const [family, list] of Object.entries(EXAMPLES)) {
      expect(list.length, family).toBeGreaterThan(0);
      for (const e of list) expect(e.html, `${family}: ${e.name}`).toMatch(/<\w+[^>]*>/);
    }
  });
});
