import { describe, expect, it } from "vitest";

import { tokenClasses, tokenHTML, tokenLineHTML } from "./token";

describe("tokenClasses", () => {
  it("adds the variants after the base class", () => {
    expect(tokenClasses()).toBe("token");
    expect(tokenClasses({ size: "sm", changed: true, cls: "x" })).toBe(
      "token token-changed token-sm x",
    );
  });

  it("refuses a size it does not have", () => {
    // @ts-expect-error not a size
    expect(() => tokenClasses({ size: "lg" })).toThrow(/size/);
  });
});

describe("tokenHTML", () => {
  it("writes a menu trigger inside its wrap", () => {
    expect(tokenHTML({ label: "después de cada deploy", attrs: { "data-tok": "when" } })).toBe(
      '<span class="token-wrap"><button type="button" class="token" aria-haspopup="menu" aria-expanded="false" data-tok="when">después de cada deploy</button></span>',
    );
  });

  it("says what the value was before an unsaved change", () => {
    const html = tokenHTML({
      label: "Staging",
      changed: true,
      changedTitle: "Antes: Staging y Producción",
    });
    expect(html).toContain('class="token token-changed"');
    expect(html).toContain('title="Antes: Staging y Producción"');
    expect(() => tokenHTML({ label: "x", changedTitle: "Antes: y" })).toThrow(/changed/);
  });

  it("says no menu when a click flips it", () => {
    expect(tokenHTML({ label: "in production too", flips: true })).toBe(
      '<span class="token-wrap"><button type="button" class="token">in production too</button></span>',
    );
  });

  it("shows an open menu, a small size, an off state and a menu after the button", () => {
    const html = tokenHTML({
      label: "Smoke, Completa de noche",
      size: "sm",
      open: true,
      disabled: true,
      id: "t1",
      menuHTML: '<div class="menu"></div>',
    });
    expect(html).toBe(
      '<span class="token-wrap"><button id="t1" type="button" class="token token-sm" aria-haspopup="menu" aria-expanded="true" disabled>Smoke, Completa de noche</button><div class="menu"></div></span>',
    );
  });

  it("escapes the label and the title", () => {
    const html = tokenHTML({ label: "<b>", changed: true, changedTitle: '"x"' });
    expect(html).toContain("&lt;b&gt;");
    expect(html).toContain("&quot;x&quot;");
  });
});

describe("tokenLineHTML", () => {
  it("holds a sentence with its tokens", () => {
    expect(tokenLineHTML("Runs <b>now</b>", { cls: "mine", attrs: { id: "s" } })).toBe(
      '<div class="token-line mine" id="s">Runs <b>now</b></div>',
    );
  });
});
