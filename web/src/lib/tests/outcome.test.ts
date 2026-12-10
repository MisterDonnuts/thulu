import { describe, expect, it } from "vitest";

import { outcomeIconHTML, outcomeLook, outcomePast, squareOf, type Outcome } from "./outcome";

describe("outcomeLook", () => {
  it("gives each outcome a tone, a glyph and a word", () => {
    expect(outcomeLook("pass")).toEqual({ tone: "ok", icon: "check", label: "Passes" });
    expect(outcomeLook("fail")).toEqual({ tone: "danger", icon: "x", label: "Fails" });
    expect(outcomeLook("blocked")).toEqual({ tone: "warn", icon: "alert", label: "Blocked" });
    expect(outcomeLook("flaky")).toEqual({ tone: "warn", icon: "~", label: "Flaky" });
    expect(outcomeLook("not_run")).toEqual({ tone: "muted", icon: "minus", label: "Couldn't run" });
    expect(outcomeLook(null)).toEqual({ tone: "muted", icon: "minus", label: "No runs" });
  });
});

describe("outcomePast", () => {
  it("says how a past run went, lowercase, for the middle of a sentence", () => {
    expect(outcomePast("pass")).toBe("passed");
    expect(outcomePast("fail")).toBe("failed");
    expect(outcomePast("not_run")).toBe("couldn't run");
  });
});

describe("outcomeIconHTML", () => {
  it("draws a named circle, large on request", () => {
    expect(outcomeIconHTML("pass")).toBe(
      '<span class="tp-ic tp-ic-ok" role="img" aria-label="Passes"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg></span>',
    );
    expect(outcomeIconHTML("fail", "lg")).toMatch(/^<span class="tp-ic tp-ic-danger tp-ic-lg"/);
  });

  it("writes the tilde for flaky, which the sprite lacks", () => {
    expect(outcomeIconHTML("flaky")).toContain(
      '<span class="tp-ic-glyph" aria-hidden="true">~</span>',
    );
  });
});

describe("squareOf", () => {
  it("maps outcomes onto the four squares", () => {
    const all: Outcome[] = ["pass", "fail", "blocked", "flaky", "not_run"];
    expect(all.map(squareOf)).toEqual(["ok", "bad", "warn", "warn", "none"]);
  });
});
