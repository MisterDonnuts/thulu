// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FLASH_MS, flashEl } from "./flash";

describe("flashEl", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("marks the element and clears the mark", () => {
    const el = document.createElement("div");
    flashEl(el);
    expect(el.className).toBe("flash");
    vi.advanceTimersByTime(FLASH_MS);
    expect(el.classList.contains("flash")).toBe(false);
  });

  it("starts the time again when the same element is revealed twice", () => {
    const el = document.createElement("div");
    flashEl(el);
    vi.advanceTimersByTime(FLASH_MS - 100);
    flashEl(el);
    vi.advanceTimersByTime(200);
    expect(el.className).toBe("flash");
  });
});
