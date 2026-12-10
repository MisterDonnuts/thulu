// Pruebas (/tests/): checks on the sheets for what jsdom cannot lay out. Each one pins a layout
// bug found in the browser pass.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(web, p), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// The first top-level rule with exactly this selector, its declarations only.
function rule(css, selector) {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
}

// The body of the first @media block with this query.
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

  // #toast-stack is body's child, outside .tp-page: a lift declared on .tp-page made the calc
  // invalid, bottom fell back to auto and the toast landed below the window. A fixed 56px lift
  // then fell short of a bar that wraps to 85px on a phone: the library measures it and writes it
  // on body, and the stack never drops below its own resting place.
  it("lifts the toast stack by the measured bar, from body", () => {
    expect(rule(css, ".tp-page")).not.toContain("--tp-bar-lift");
    expect(css).not.toMatch(/--tp-bar-lift:\s*\d/);
    const stack = rule(css, ".tp-has-bar #toast-stack");
    expect(stack).toContain("max(var(--s-5)");
    expect(stack).toContain("var(--tp-bar-lift, 0px)");
  });

  // The sticky bar was the only child of a host div exactly its height, so it had no room to
  // stick: it sat below the list, off-screen.
  it("lets the selection bar stick inside the whole library", () => {
    expect(rule(css, "#tp-lib-bar")).toContain("display: contents");
  });

  // At 390 the trail wrapped as "Pruebas > shop-web-…" then "> Entornos y cuentas".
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
    expect(rule(css, ".tp-ck-long:has(> .tp-ck-more:not([open])) > p")).toContain(
      "-webkit-line-clamp: 4",
    );
  });

  // Padding on a subgrid does not widen a fixed track: it ate the gap between box and icon.
  it("keeps the library row's inset in the first track, not in subgrid padding", () => {
    expect(rule(css, ".tp-lrs")).toContain("calc(var(--s-4) + var(--tp-box-col))");
    expect(rule(css, ".tp-lr")).not.toContain("padding-inline-start");
    expect(rule(css, ".tp-lr > .tp-lcb")).toContain("margin-inline-start: var(--s-4)");
  });

  // One ellipsis for the whole line ate the stage first ("… · R…"): the title gives way, the
  // stage reads whole.
  it("cuts a Resumen row's title with an ellipsis and keeps the stage whole", () => {
    const meta = rule(css, ".tp-rn .tp-meta");
    expect(meta).toContain("flex-wrap: nowrap");
    expect(meta).toContain("gap: 0");
    expect(rule(css, ".tp-rn .tp-meta > span")).toContain("flex: none");
    const first = rule(css, ".tp-rn .tp-meta > span:first-child");
    expect(first).toContain("text-overflow: ellipsis");
    expect(first).toContain("min-width: 0");
    expect(css).not.toContain(".tp-rn .tp-meta > span:last-child:not(:first-child)");
  });

  it("lines panel rows up with their heading", () => {
    expect(rule(css, ".tp-rrs,\n.tp-erows")).toContain("padding-inline: var(--s-3)");
  });

  it("draws Detalles técnicos as a closed card", () => {
    const tech = rule(css, ".tp-tech");
    expect(tech).toContain("border: 1px solid var(--line)");
    expect(tech).toContain("border-radius: var(--r-lg)");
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

describe("meta separators", () => {
  it("use the same dot in Colecciones and Por revisar as everywhere else", () => {
    for (const p of ["src/styles/tests/collections.css", "src/styles/tests/review.css"]) {
      const css = read(p);
      expect(css, p).not.toMatch(/border-radius: 50%;\s*background: var\(--fg-4\)/);
      expect(css, p).toContain('content: "·"');
    }
  });
});
