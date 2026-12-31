// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { pathChartHTML, pathLegendHTML, type PathLink, type PathNode } from "./path-chart";

const node = (x: number, over: Partial<PathNode> = {}): PathNode => ({
  x,
  lines: ["Build"],
  title: "Build",
  ...over,
});

function draw(nodes: PathNode[], links: PathLink[] = []): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = pathChartHTML({ width: 400, height: 180, label: "The path", nodes, links });
  return box;
}

describe("pathChartHTML", () => {
  it("names the chart and draws a node per stage with its state", () => {
    const box = draw([node(50, { value: "2", state: "now" }), node(200)]);
    expect(box.querySelector("svg")?.getAttribute("aria-label")).toBe("The path");
    expect([...box.querySelectorAll(".path-value")].map((n) => n.textContent)).toEqual(["2", ""]);
    expect(box.querySelectorAll(".path-halo")).toHaveLength(1);
    expect(box.querySelectorAll(".path-node[data-unseen]")).toHaveLength(1);
  });

  it("draws an arrow without a depth and an arc with one", () => {
    const box = draw(
      [],
      [
        { from: 50, to: 200, title: "on" },
        { from: 50, to: 350, title: "over", depth: 18, label: "skipped" },
        {
          from: 200,
          to: 50,
          title: "back",
          depth: 30,
          tone: "warn",
          label: "R2",
          labelWidth: 46,
        },
      ],
    );
    const [on, over, back] = box.querySelectorAll(".path-link");
    expect(on.querySelector("line")).not.toBeNull();
    expect(over.hasAttribute("data-skip")).toBe(true);
    expect(over.querySelector(".path-count")?.textContent).toBe("skipped");
    expect(back.hasAttribute("data-skip")).toBe(false);
    expect(back.querySelector(".path-pill-text")?.textContent).toBe("R2");
    expect(box.querySelectorAll("marker")).toHaveLength(2);
  });

  it("escapes the texts and drops a color that is not hex", () => {
    const box = draw([node(50, { lines: ["<b>x"], title: "<i>", color: "red;x:y" })]);
    expect(box.querySelector("b, i")).toBeNull();
    expect(box.querySelector(".path-dot")?.hasAttribute("style")).toBe(false);
  });

  it("refuses a tone that does not exist", () => {
    const bad = { from: 0, to: 1, title: "", tone: "loud" } as unknown as PathLink;
    expect(() => draw([], [bad])).toThrow(/no tone "loud"/);
  });
});

describe("pathLegendHTML", () => {
  it("leads each entry with what it explains", () => {
    const box = document.createElement("div");
    box.innerHTML = pathLegendHTML([
      { node: "7", label: "times" },
      { link: "warn", label: "sent back" },
      { icon: "help", tone: "special", label: "questions" },
      { label: "R8 = round 8" },
    ]);
    const items = [...box.querySelectorAll(".path-legend-item")];
    expect(items.map((i) => i.firstElementChild?.className ?? "")).toEqual([
      "path-key-node",
      "path-key-link",
      expect.stringContaining("glyph"),
      "",
    ]);
  });
});
