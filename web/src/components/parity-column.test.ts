import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { columnHTML, type ColumnOptions } from "../lib/ui/column";
import { glyphHTML, type GlyphOptions } from "../lib/ui/glyph";
import Column from "./Column.astro";
import Glyph from "./Glyph.astro";
import { normalize } from "./parity-normalize";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

describe("Column.astro and columnHTML()", () => {
  const cases: Array<{ name: string; ts: ColumnOptions }> = [
    { name: "a name alone", ts: { label: "Build" } },
    {
      name: "every part",
      ts: {
        label: "Build & test",
        color: "#5fa8d3",
        count: "1/4",
        fold: true,
        scroll: true,
        resize: { label: "Resize", title: "Drag to resize" },
        canEdit: true,
        flags: ["over"],
        id: "c1",
        cls: "mine",
        attrs: { "data-stage": "build" },
        bodyHTML: '<div class="col-list"></div>',
      },
    },
    { name: "being edited", ts: { label: "Build", fold: true, canEdit: true, editing: true } },
  ];
  for (const c of cases) {
    it(c.name, async () => {
      const { bodyHTML, cls, attrs, ...props } = c.ts;
      const astro = await container.renderToString(Column, {
        props: { ...props, class: cls, ...attrs },
        slots: bodyHTML ? { default: bodyHTML } : {},
      });
      expect(normalize(astro)).toBe(normalize(columnHTML(c.ts)));
    });
  }
});

describe("Glyph.astro and glyphHTML()", () => {
  const cases: GlyphOptions[] = [
    {},
    { icon: "tt-bug", color: "#d76b6b", label: "Bug", cls: "x", attrs: { id: "g" } },
    { icon: "alert", size: "sm", tone: "danger" },
  ];
  for (const ts of cases) {
    it(JSON.stringify(ts), async () => {
      const { cls, attrs, ...props } = ts;
      const astro = await container.renderToString(Glyph, {
        props: { ...props, class: cls, ...attrs },
      });
      expect(normalize(astro)).toBe(normalize(glyphHTML(ts)));
    });
  }
});
