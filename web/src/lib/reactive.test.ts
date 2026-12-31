// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { dirty, paint } from "./reactive";
import { columnClasses } from "./ui/column";
import { taskCardEl } from "./ui/task-card";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("dirty.isDragging", () => {
  it("is false with nothing picked up", () => {
    document.body.innerHTML = `<div class="task-card"></div><div class="col"></div>`;
    expect(dirty.isDragging()).toBe(false);
  });

  it("sees a board card the pointer picked up", () => {
    document.body.innerHTML = `<div class="task-card task-card-dragging"></div>`;
    expect(dirty.isDragging()).toBe(true);
  });

  it("sees a card built with the dragging flag", () => {
    document.body.appendChild(taskCardEl({ id: "t1", flags: ["dragging"] }));
    expect(dirty.isDragging()).toBe(true);
  });

  it("does not take a ghost or a lifted card for a drag", () => {
    document.body.innerHTML = `<div class="task-card task-card-ghost"></div><div class="task-card task-card-lifted"></div>`;
    expect(dirty.isDragging()).toBe(false);
  });

  it("still sees a column or a subtask row being dragged", () => {
    document.body.innerHTML = `<div class="${columnClasses(["dragging"])}"></div>`;
    expect(dirty.isDragging()).toBe(true);
    document.body.innerHTML = `<div class="${columnClasses(["picked"])}"></div>`;
    expect(dirty.isDragging()).toBe(true);
    document.body.innerHTML = `<div class="${columnClasses(["over"])}"></div>`;
    expect(dirty.isDragging()).toBe(false);
    document.body.innerHTML = `<div class="st-row dragging"></div>`;
    expect(dirty.isDragging()).toBe(true);
  });
});

describe("paint", () => {
  const row = (id: string) => `<li data-id="${id}"><button>${id}</button></li>`;

  it("leaves the same markup alone", () => {
    expect(paint(document.body, row("a"))).toBe(true);
    const li = document.body.firstChild;
    expect(paint(document.body, row("a"))).toBe(false);
    expect(document.body.firstChild).toBe(li);
  });

  it("paints again when something else replaced it", () => {
    paint(document.body, row("a"));
    document.body.innerHTML = "loading";
    expect(paint(document.body, row("a"))).toBe(true);
  });

  it("keeps the focus on the same row when one arrives on top", () => {
    paint(document.body, row("a") + row("b"));
    document.querySelector<HTMLElement>('[data-id="b"] button')?.focus();
    paint(document.body, row("new") + row("a") + row("b"));
    expect(document.activeElement?.textContent).toBe("b");
  });
});
