import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(web, "src/styles/primitives/steps.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function block(start) {
  const at = css.indexOf(start);
  expect(at, start).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf("{", at); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(at, i + 1);
  }
  return css.slice(at);
}

describe("step track fade", () => {
  it("fades the right edge only while the track has more to scroll", () => {
    const path = block("\n.step-list-track {");
    expect(path).not.toMatch(/mask-image:[^;]*\d+%\s*,\s*transparent/);
    expect(path).toContain("var(--step-track-fade)");
    expect(block("@property --step-track-fade")).toMatch(/initial-value:\s*0px/);
    const timeline = block("@supports (animation-timeline: scroll())");
    expect(timeline).toContain("scroll(self inline)");
    expect(timeline).toMatch(/animation-timeline:\s*var\(/);
    expect(block("@keyframes octopus-step-track-fade")).toMatch(
      /100%\s*\{\s*--step-track-fade:\s*0px/,
    );
  });
});
