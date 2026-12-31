// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { setDisclosed } from "./collapse";

function one<T extends Element = HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
}

describe("setDisclosed", () => {
  it("syncs aria-expanded with the hidden body", () => {
    document.body.innerHTML = `<button aria-expanded="false"></button><div hidden></div>`;
    const btn = one<HTMLButtonElement>("button");
    const body = one("div");
    setDisclosed(btn, body, true);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    setDisclosed(btn, body, false);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);
  });
});
