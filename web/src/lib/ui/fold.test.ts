// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  bindFolds,
  FOLD_EVENT,
  foldHTML,
  type FoldToggleDetail,
  forgetFolds,
  toggleFold,
} from "./fold";

const get = (sel: string) => document.querySelector<HTMLElement>(sel) as HTMLElement;
const draw = () => {
  document.body.innerHTML = foldHTML({
    key: "engine:claude",
    title: "<Claude>",
    actionsHTML: '<button id="act">Update</button>',
    bodyHTML: "<p>detail</p>",
  });
  return {
    fold: get("[data-fold]"),
    btn: get(".fold-toggle"),
    body: get(".fold-body"),
  };
};

describe("fold", () => {
  beforeAll(() => bindFolds(document));
  afterEach(forgetFolds);

  it("opens and closes from its button and says so", () => {
    const { btn, body, fold } = draw();
    const seen: boolean[] = [];
    fold.addEventListener(FOLD_EVENT, (e) =>
      seen.push((e as CustomEvent<FoldToggleDetail>).detail.open),
    );
    expect(body.hidden).toBe(true);
    btn.click();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.getAttribute("aria-controls")).toBe(body.id);
    expect(body.hidden).toBe(false);
    btn.click();
    expect(body.hidden).toBe(true);
    expect(seen).toEqual([true, false]);
  });

  it("stays open when the list is painted again", () => {
    draw().btn.click();
    expect(draw().body.hidden).toBe(false);
  });

  it("does not open from an action beside it", () => {
    const { body } = draw();
    get("#act").click();
    expect(body.hidden).toBe(true);
  });

  it("escapes the title and refuses an unknown tone", () => {
    expect(draw().btn.textContent).toBe("<Claude>");
    expect(() =>
      foldHTML({ key: "x", title: "x", state: "x", tone: "red" as never, bodyHTML: "" }),
    ).toThrow(/tone/);
  });

  it("opens from code", () => {
    const { fold, body } = draw();
    toggleFold(fold, true);
    expect(body.hidden).toBe(false);
  });
});
