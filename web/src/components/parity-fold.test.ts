import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { foldHTML, foldSectionHTML, type FoldOptions } from "../lib/ui/fold";
import Fold from "./Fold.astro";
import { normalize } from "./parity-normalize";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

describe("Fold.astro and foldHTML()", () => {
  const cases: Array<{ name: string; ts: FoldOptions }> = [
    { name: "closed", ts: { key: "claude", title: "Claude Code", bodyHTML: "<p>x</p>" } },
    {
      name: "every zone, open",
      ts: {
        key: "codex",
        title: "Codex",
        meta: "2 agents",
        state: "Failed",
        tone: "danger",
        actionsHTML: '<button class="btn">Update</button>',
        bodyHTML: "<p>x</p>",
        open: true,
        cls: "mine",
        toggleAttrs: { "data-id": "codex" },
        attrs: { id: "f1" },
      },
    },
  ];
  for (const c of cases) {
    it(c.name, async () => {
      const { cls, attrs, bodyHTML, actionsHTML, ...props } = c.ts;
      const astro = await container.renderToString(Fold, {
        props: { ...props, class: cls, ...attrs },
        slots: { default: bodyHTML, ...(actionsHTML ? { actions: actionsHTML } : {}) },
      });
      expect(normalize(astro)).toBe(normalize(foldHTML(c.ts)));
    });
  }
});

describe("foldSectionHTML()", () => {
  it("names the section with its title, and takes the full width without one", () => {
    expect(foldSectionHTML({ title: "Version", bodyHTML: "2.1" })).toBe(
      '<section class="fold-section" aria-label="Version"><h4 class="fold-section-title">Version</h4>' +
        '<div class="fold-section-body">2.1</div></section>',
    );
    expect(foldSectionHTML({ title: "Cases", count: 3, bodyHTML: "" })).toContain(
      '<h4 class="fold-section-title">Cases <span class="count">3</span></h4>',
    );
    expect(foldSectionHTML({ bodyHTML: "a form" })).toBe(
      '<section class="fold-section fold-section-plain"><div class="fold-section-body">a form</div></section>',
    );
  });
});
