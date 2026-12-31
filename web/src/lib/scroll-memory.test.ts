// @vitest-environment jsdom
import { expect, it } from "vitest";

import { keepScroll, restoreScroll } from "./scroll-memory";

const box = (top = 0, left = 0) => {
  const el = document.createElement("div");
  el.scrollTop = top;
  el.scrollLeft = left;
  return el;
};

it("puts each box back where it was, once, and only for its own key", () => {
  keepScroll("b1", [
    ["", box(0, 300)],
    ["dev", box(500)],
    ["done", box()],
  ]);
  const other = box();
  restoreScroll("b2", [["dev", other]]);
  expect(other.scrollTop).toBe(0);

  const [board, dev, fresh] = [box(), box(), box()];
  restoreScroll("b1", [
    ["", board],
    ["dev", dev],
    ["new-stage", fresh],
  ]);
  expect([board.scrollLeft, dev.scrollTop, fresh.scrollTop]).toEqual([300, 500, 0]);

  dev.scrollTop = 20;
  restoreScroll("b1", [["dev", dev]]);
  expect(dev.scrollTop).toBe(20);
});
