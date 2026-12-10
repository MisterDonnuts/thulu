// The Cambios tab (src/lib/diff/): checks on the sources for what jsdom cannot lay out, the sticky
// bars in the drawer body and the needs-you link in pages/tasks.astro.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(web, p), "utf8");

function rule(css, selector) {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
}

describe("sticky bars in the drawer body", () => {
  const css = read("src/styles/task-diff.css");

  // Sticky offsets count from inside the scroll root's padding (18 px top, 40 px bottom in the
  // drawer): a bar at top 0 / bottom 0 leaves that strip open and the code scrolls through it.
  it("meet the drawer's edges by subtracting the measured padding", () => {
    expect(rule(css, ".df-bar")).toContain("top: calc(-1 * var(--df-pad-t))");
    expect(rule(css, ".df-approve")).toContain("bottom: calc(-1 * var(--df-pad-b))");
    expect(rule(css, ".df-fh")).toContain("top: calc(var(--df-fh-top) - var(--df-pad-t) - 1px)");
    expect(rule(css, ".df-picker")).toContain("top: calc(var(--df-bar-h) - var(--df-pad-t) - 1px)");
  });

  // The measured heights are whole pixels: a rounded-down bar height left a strip of code showing
  // between the summary bar and the phone picker.
  it("tuck the picker and the file headers 1 px under the bar above them", () => {
    expect(rule(css, ".df-picker")).toMatch(/- 1px\);/);
    expect(rule(css, ".df-fh")).toMatch(/- 1px\);/);
  });

  // Rounded corners on a stuck header left notches where the code scrolling under it showed.
  it("give the stuck file header square corners and let the card clip to its rounding", () => {
    expect(rule(css, ".df-card")).toContain("overflow: clip;");
    expect(rule(css, ".df-fh")).not.toContain("border-radius");
    expect(rule(css, ".df-card.is-shut .df-fh")).not.toContain("border-radius");
  });

  it("measures that padding from the scroll root", () => {
    const tab = read("src/lib/diff/task-tab.ts");
    expect(tab).toContain('root.style.setProperty("--df-pad-t", cs.paddingTop)');
    expect(tab).toContain('root.style.setProperty("--df-pad-b", cs.paddingBottom)');
  });
});

describe("the Te necesita card of an approval", () => {
  it("offers Ver cambios first and with its arrow", () => {
    const page = read("src/pages/tasks.astro");
    const line = page.split("\n").find((l) => l.includes('t("tasks.diff.see_changes")')) ?? "";
    expect(line).toContain("btns.unshift(");
    expect(line).not.toMatch(/,\s*true\)\);/);
  });
});
