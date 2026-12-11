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

  it("meet the drawer's edges by subtracting the measured padding", () => {
    expect(rule(css, ".df-bar")).toContain("top: calc(-1 * var(--df-pad-t))");
    expect(rule(css, ".df-approve")).toContain("bottom: calc(-1 * var(--df-pad-b))");
    expect(rule(css, ".df-fh")).toContain("top: calc(var(--df-fh-top) - var(--df-pad-t) - 1px)");
    expect(rule(css, ".df-picker")).toContain("top: calc(var(--df-bar-h) - var(--df-pad-t) - 1px)");
  });

  it("tuck the picker and the file headers 1 px under the bar above them", () => {
    expect(rule(css, ".df-picker")).toMatch(/- 1px\);/);
    expect(rule(css, ".df-fh")).toMatch(/- 1px\);/);
  });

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
