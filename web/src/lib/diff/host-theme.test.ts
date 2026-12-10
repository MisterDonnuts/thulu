// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { upsertHostThemeStyle, type AdoptedThemeStyle } from "./host-theme";

function shadow(): ShadowRoot {
  const host = document.createElement("div");
  document.body.append(host);
  return host.attachShadow({ mode: "open" });
}

describe("upsertHostThemeStyle", () => {
  it("adopts the theme CSS as a sheet and inserts no <style> (the CSP refuses it)", () => {
    const root = shadow();
    const node = upsertHostThemeStyle({ shadowRoot: root, themeCSS: ":host{--x:1}" });
    expect(root.querySelector("style")).toBeNull();
    expect(node?.parentNode).toBe(root);
    expect(root.adoptedStyleSheets).toHaveLength(1);
    expect(node?.textContent).toBe(":host{--x:1}");
  });

  it("rewrites the same sheet, follows textContent writes and drops it on remove()", () => {
    const root = shadow();
    const first = upsertHostThemeStyle({ shadowRoot: root, themeCSS: ":host{--x:1}" });
    const again = upsertHostThemeStyle({
      shadowRoot: root,
      currentNode: first,
      themeCSS: ":host{--x:2}",
    }) as AdoptedThemeStyle;
    expect(again).toBe(first);
    expect(root.adoptedStyleSheets).toEqual([again.sheet]);
    again.textContent = ":host{--x:3}";
    expect(again.textContent).toBe(":host{--x:3}");
    again.remove();
    expect(root.adoptedStyleSheets).toHaveLength(0);
  });

  it("removes the sheet when the theme CSS empties", () => {
    const root = shadow();
    const node = upsertHostThemeStyle({ shadowRoot: root, themeCSS: "a{}" });
    expect(
      upsertHostThemeStyle({ shadowRoot: root, currentNode: node, themeCSS: " " }),
    ).toBeUndefined();
    expect(root.adoptedStyleSheets).toHaveLength(0);
  });
});
