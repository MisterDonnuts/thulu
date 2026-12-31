import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { buttonHTML } from "../lib/ui/button";
import { secretRowHTML, type SecretRowOptions } from "../lib/ui/secret";
import { normalize } from "./parity-normalize";
import SecretRow from "./SecretRow.astro";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

const actionsHTML = buttonHTML({ label: "Remove", size: "sm" });

describe("SecretRow.astro and secretRowHTML()", () => {
  const cases: Array<{ name: string; o: SecretRowOptions }> = [
    {
      name: "a new one asks for the name and the value",
      o: {
        nameField: { label: "Name", value: "TOKEN", attrs: { "data-f": "name" } },
        valueField: { label: "Value", type: "password", value: "<x>", placeholder: "Value" },
        actionsHTML,
        attrs: { "data-uid": "1" },
      },
    },
    { name: "a saved one never shows its value", o: { name: "TOKEN <a>", status: "Saved" } },
    {
      name: "one being removed",
      o: { name: "TOKEN", status: "Removed on save", removing: true, cls: "wide", actionsHTML },
    },
  ];
  for (const c of cases) {
    it(c.name, async () => {
      const { cls, attrs, actionsHTML: actions, ...props } = c.o;
      const astro = await container.renderToString(SecretRow, {
        props: { ...props, class: cls, ...attrs },
        slots: actions ? { default: actions } : {},
      });
      expect(normalize(astro)).toBe(normalize(secretRowHTML(c.o)));
    });
  }

  it("keeps a password out of the browser's saved logins", () => {
    const html = secretRowHTML({ name: "TOKEN", valueField: { label: "Value", type: "password" } });
    expect(html).toContain('autocomplete="new-password"');
  });

  it("refuses a row with no name, and one with a state and a value", () => {
    expect(() => secretRowHTML({ status: "Saved" })).toThrow(/a name or a field/);
    expect(() =>
      secretRowHTML({ name: "TOKEN", status: "Saved", valueField: { label: "Value" } }),
    ).toThrow(/its state or asks/);
  });
});
