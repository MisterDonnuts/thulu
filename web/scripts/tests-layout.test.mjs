import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(web, p), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function rule(css, selector) {
  const sheet = `\n${css}`;
  const at = sheet.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return sheet.slice(at, sheet.indexOf("}", at));
}

function media(css, query) {
  const at = css.indexOf(`@media ${query} {`);
  expect(at, query).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf("{", at); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(at, i);
  }
  return css.slice(at);
}

describe("Pruebas base sheet", () => {
  const css = read("src/styles/tests/base.css");

  it("lifts the toast stack by the measured bar, from body", () => {
    expect(rule(css, ".tp-page")).not.toContain("--tp-bar-lift");
    expect(css).not.toMatch(/--tp-bar-lift:\s*\d/);
    const stack = rule(css, ".tp-has-bar #toast-stack");
    expect(stack).toContain("max(var(--s-5)");
    expect(stack).toContain("var(--tp-bar-lift, 0px)");
  });

  it("lets the selection bar stick inside the whole library", () => {
    expect(rule(css, "#tp-lib-bar")).toContain("display: contents");
  });

  it("never starts a wrapped breadcrumb line with the chevron", () => {
    const head = read("src/styles/primitives/page-head.css");
    const list = rule(head, ".crumbs:not(.crumbs-line) .crumbs-list");
    expect(list).toContain("overflow-x: clip");
    expect(list).toContain("column-gap: calc(var(--crumb-sep) + var(--s-1))");
    expect(rule(head, ".crumbs:not(.crumbs-line) .crumb + .crumb")).toContain(
      "margin-inline-start: calc(var(--crumb-sep) * -1)",
    );
  });

  it("shows four lines of a long Esperaba / Vio until it is opened", () => {
    expect(
      rule(
        read("src/styles/primitives/run-steps.css"),
        ".check-result-long:has(> .check-result-more:not([open])) > p",
      ),
    ).toContain("-webkit-line-clamp: 4");
  });

  it("lines the marks, the keys and the environments of the library up in one grid", () => {
    expect(rule(css, ".tp-lrs")).toContain("grid-template-columns");
    expect(rule(css, ".tp-lr")).toContain("grid-template-columns: subgrid");
    expect(rule(css, ".tp-lra")).toContain("grid-template-columns: subgrid");
  });

  it("cuts a Resumen row's title with an ellipsis and keeps the stage whole", () => {
    const meta = read("src/styles/primitives/meta.css");
    expect(meta).toMatch(/\.meta-line-one \{[^}]*flex-wrap: nowrap/);
    expect(meta).toMatch(/\.meta-line-one > \.meta-part \{[^}]*flex: none/);
    expect(meta).toMatch(/\.meta-part:first-child \{[^}]*text-overflow: ellipsis/);
  });
});

describe("selection bars", () => {
  it("shows the mixed state of the select-all box on the inverted bar", () => {
    const css = read("src/styles/primitives/action-bar.css");
    expect(rule(css, ".action-bar .check-input:indeterminate")).toContain(
      "accent-color: var(--accent)",
    );
  });

  it("keeps Por revisar's bar on one row on a phone", () => {
    const css = read("src/styles/tests/review.css");
    const narrow = [...css.matchAll(/@media \(max-width: 820px\) \{/g)].map((m) =>
      media(css.slice(m.index), "(max-width: 820px)"),
    );
    expect(narrow.some((b) => /\.trv-bar \.action-bar-label \{\s*flex-basis: auto;/.test(b))).toBe(
      true,
    );
  });
});
