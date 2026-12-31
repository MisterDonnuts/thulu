import { describe, expect, it } from "vitest";

import { glyphHTML, type GlyphTone } from "./glyph";

describe("glyphHTML", () => {
  it("draws the icon in the color of the data, and a dot without an icon", () => {
    expect(glyphHTML({ icon: "tt-bug", color: "#d44" })).toBe(
      '<span class="glyph glyph-tint" style="--glyph-color:#d44" aria-hidden="true"><svg class="ico" aria-hidden="true"><use href="#i-tt-bug"/></svg></span>',
    );
    expect(glyphHTML()).toBe(
      '<span class="glyph" aria-hidden="true"><span class="glyph-dot"></span></span>',
    );
  });

  it("is an image when it says something", () => {
    const html = glyphHTML({ icon: "alert", tone: "danger", label: 'Urgent "now"' });
    expect(html).toContain('role="img" aria-label="Urgent &quot;now&quot;"');
    expect(html).toContain('data-tone="danger"');
  });

  it("holds the pulsing dot of work under way where the icon would be", () => {
    expect(glyphHTML({ live: true, tone: "info" })).toBe(
      '<span class="glyph glyph-live" data-tone="info" aria-hidden="true"><span class="dot dot-info dot-pulse" aria-hidden="true"></span></span>',
    );
  });

  it("refuses a tone it does not know", () => {
    expect(() => glyphHTML({ tone: "blue" as GlyphTone })).toThrow("no tone");
  });
});
