// The stage path under a task's title: checks on task-view.css for what jsdom cannot lay out.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(web, "src/styles/task-view.css"), "utf8").replace(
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

describe("stage path fade", () => {
  // The path is as wide as its steps when they fit; a fixed 92% fade ate the tail of the last step
  // ("Hechc") with 650 px free beside it.
  it("fades the right edge only while the path has more to scroll", () => {
    const path = block("\n.tv-path {");
    expect(path).not.toMatch(/mask-image:[^;]*\d+%\s*,\s*transparent/);
    expect(path).toContain("var(--tv-path-fade)");
    expect(block("@property --tv-path-fade")).toMatch(/initial-value:\s*0px/);
    const timeline = block("@supports (animation-timeline: scroll())");
    expect(timeline).toContain("scroll(self inline)");
    // Through a variable: a minifier that folds a literal timeline into the shorthand loses it.
    expect(timeline).toMatch(/animation-timeline:\s*var\(/);
    expect(block("@keyframes tv-path-fade")).toMatch(/100%\s*\{\s*--tv-path-fade:\s*0px/);
  });
});
