import { describe, expect, it } from "vitest";

import { paneBarHTML, type PaneBarEdge } from "./pane-bar";

describe("paneBarHTML", () => {
  it("writes its parts in order, the texts escaped", () => {
    expect(
      paneBarHTML({
        leadHTML: "<i></i>",
        title: "<t>",
        text: "<x>",
        html: "<b></b>",
        endHTML: "<u></u>",
      }),
    ).toBe(
      '<div class="pane-bar pane-bar-top"><i></i><strong class="pane-bar-title">&lt;t&gt;</strong>' +
        '<span class="pane-bar-text">&lt;x&gt;</span><b></b><div class="pane-bar-end"><u></u></div></div>',
    );
  });

  it("is a named region when it has a label", () => {
    expect(paneBarHTML({ edge: "bottom", label: "Waiting" })).toBe(
      '<div class="pane-bar pane-bar-bottom" role="region" aria-label="Waiting"></div>',
    );
  });

  it("draws no line without an edge, and refuses one it does not know", () => {
    expect(paneBarHTML({ edge: "none" })).toBe('<div class="pane-bar"></div>');
    expect(() => paneBarHTML({ edge: "left" as PaneBarEdge })).toThrow(/no edge/);
  });
});
