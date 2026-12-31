import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { consoleEventHTML, consoleHTML, type ConsoleOptions } from "../lib/ui/console";
import Console from "./Console.astro";
import { normalize } from "./parity-normalize";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

describe("Console.astro and consoleHTML()", () => {
  const cases: Array<{ name: string; ts: ConsoleOptions }> = [
    { name: "a line of text", ts: { label: "Output", text: "listening on 8080" } },
    {
      name: "short, with an id and events",
      ts: {
        label: "Output",
        maxHeight: "sm",
        id: "out",
        cls: "mine",
        attrs: { "data-run": "a" },
        html: consoleEventHTML({ head: "result", text: "done", tone: "ok" }),
      },
    },
  ];
  for (const c of cases) {
    it(c.name, async () => {
      const { text, html, cls, attrs, ...props } = c.ts;
      const astro = await container.renderToString(Console, {
        props: { ...props, class: cls, ...attrs },
        slots: { default: html ?? text ?? "" },
      });
      expect(normalize(astro)).toBe(normalize(consoleHTML(c.ts)));
    });
  }

  it("needs a name and refuses a height it does not have", () => {
    expect(() => consoleHTML({ label: "" })).toThrow(/needs a label/);
    expect(() => consoleHTML({ label: "x", maxHeight: "xl" as "lg" })).toThrow(/no height/);
  });
});

describe("consoleEventHTML", () => {
  it("escapes what the run wrote and marks the tone", () => {
    const html = consoleEventHTML({ head: "user", text: "<b>x</b>", tone: "accent" });
    expect(html).toContain('data-tone="accent"');
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("is only a head when there is nothing to say", () => {
    expect(consoleEventHTML({ head: "init" })).toBe(
      '<div class="console-event"><span class="console-event-head">init</span></div>',
    );
  });
});
