import { describe, expect, it } from "vitest";

import { actionBarClasses, actionBarHTML } from "./action-bar";

describe("actionBarHTML", () => {
  it("is a named region with its label and actions", () => {
    expect(
      actionBarHTML({
        label: "3 casos elegidos",
        actionsHTML: '<button class="btn">Cancelar</button>',
      }),
    ).toBe(
      '<div class="action-bar" role="region" aria-label="3 casos elegidos">' +
        '<span class="action-bar-label">3 casos elegidos</span>' +
        '<div class="action-bar-actions"><button class="btn">Cancelar</button></div></div>',
    );
  });

  it("sticks to the bottom, takes a lead and its own region name", () => {
    const html = actionBarHTML({
      label: "3 elegidos",
      regionLabel: "Candidatos elegidos",
      leadHTML: '<input type="checkbox" class="check-input">',
      actionsHTML: "",
      sticky: true,
      id: "bar",
      cls: "x",
      attrs: { "data-bar": "1" },
    });
    expect(html).toMatch(
      /^<div id="bar" class="action-bar action-bar-sticky x" role="region" aria-label="Candidatos elegidos" data-bar="1"><input type="checkbox" class="check-input"><span class="action-bar-label">3 elegidos<\/span>/,
    );
  });

  it("escapes the label", () => {
    expect(actionBarHTML({ label: "<b>", actionsHTML: "" })).toContain("&lt;b&gt;");
    expect(actionBarClasses()).toBe("action-bar");
  });
});
