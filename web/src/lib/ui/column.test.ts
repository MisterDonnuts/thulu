// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  columnEl,
  columnFlagClass,
  columnHTML,
  columnsClasses,
  hasColumnFlag,
  setColumnFlag,
  setColumnGesture,
  setColumnMode,
  setColumnWidth,
  type ColumnFlag,
  type ColumnsLayout,
} from "./column";

describe("columnHTML", () => {
  it("escapes the name and drops a color that is not one", () => {
    const html = columnHTML({ label: "<b>B&B</b>", color: "red;x" });
    expect(html).toContain('<span class="col-title">&lt;b&gt;B&amp;B&lt;/b&gt;</span>');
    expect(html).not.toContain("red;x");
  });

  it("names the grip and the menu after the column", () => {
    const col = columnEl({ label: "Build", canEdit: true, editing: true });
    expect(col.querySelector("[data-col-grip]")?.getAttribute("aria-label")).toContain("Build");
    expect(col.querySelector("[data-col-menu]")?.getAttribute("aria-label")).toContain("Build");
  });
});

describe("a column in the page", () => {
  let col: HTMLElement;
  beforeEach(() => {
    col = columnEl({ label: "Build", fold: true });
  });
  const hidden = (sel: string) => col.querySelector<HTMLElement>(sel)?.hidden;

  it("shows the tools of its mode", () => {
    setColumnMode(col, { canEdit: true });
    expect([hidden(".col-grip"), hidden(".col-menu-btn"), hidden(".col-fold")]).toEqual([
      true,
      false,
      false,
    ]);
    setColumnMode(col, { canEdit: true, editing: true });
    expect([hidden(".col-grip"), hidden(".col-menu-btn"), hidden(".col-fold")]).toEqual([
      false,
      false,
      true,
    ]);
    setColumnMode(col, { canEdit: false, editing: true });
    expect([hidden(".col-grip"), hidden(".col-menu-btn"), hidden(".col-fold")]).toEqual([
      true,
      true,
      false,
    ]);
    expect(hasColumnFlag(col, "editing")).toBe(false);
  });

  it("keeps a width until it is cleared", () => {
    setColumnWidth(col, 300);
    expect(col.style.getPropertyValue("--col-w")).toBe("300px");
    expect(col.classList.contains("col-sized")).toBe(true);
    setColumnWidth(col, null);
    expect(col.style.getPropertyValue("--col-w")).toBe("");
    expect(col.classList.contains("col-sized")).toBe(false);
  });

  it("marks and unmarks a flag, and refuses one it does not know", () => {
    setColumnFlag(col, "over", true);
    expect(col.classList.contains(columnFlagClass("over"))).toBe(true);
    setColumnFlag(col, "over", false);
    expect(hasColumnFlag(col, "over")).toBe(false);
    expect(() => columnFlagClass("nope" as ColumnFlag)).toThrow("no flag");
  });

  it("holds one gesture at a time", () => {
    setColumnGesture("drag");
    expect(document.body.className).toBe("cols-dragging");
    setColumnGesture("resize");
    expect(document.body.className).toBe("cols-resizing");
    setColumnGesture(null);
    expect(document.body.className).toBe("");
  });

  it("lays columns out in a strip or a grid", () => {
    expect(columnsClasses()).toBe("cols");
    expect(columnsClasses("grid", "x")).toBe("cols cols-grid x");
    expect(() => columnsClasses("masonry" as ColumnsLayout)).toThrow("no layout");
  });
});
