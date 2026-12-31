// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { loadState } from "./load-state";
import { emptyRowHTML } from "./ui/empty";

function table(rows: string): HTMLElement {
  document.body.innerHTML = `<div class="table-wrap"><table><tbody id="b">${rows}</tbody></table></div>`;
  return document.querySelector<HTMLElement>("#b") ?? document.body;
}
const note = () => document.querySelector<HTMLElement>(".callout-danger");

describe("loadState", () => {
  it("puts the error and Retry where it said loading", () => {
    const list = table(emptyRowHTML(undefined, { cols: 3, loading: true }));
    const retry = vi.fn();
    loadState(list, { title: "No runs", retry, cols: 3 }).failed(new Error("HTTP 500"));
    expect(list.textContent).toContain("HTTP 500");
    expect(list.querySelector("td")?.getAttribute("colspan")).toBe("3");
    list.querySelector<HTMLElement>("[data-load-retry]")?.click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("leaves the same error alone when a poll fails again, so Retry keeps the focus", () => {
    const list = table("");
    const state = loadState(list, { title: "No runs", retry: vi.fn(), cols: 3 });
    state.failed(new Error("HTTP 500"));
    const retry = list.querySelector("[data-load-retry]");
    state.failed(new Error("HTTP 500"));
    expect(list.querySelector("[data-load-retry]")).toBe(retry);
    state.failed(new Error("HTTP 502"));
    expect(list.textContent).toContain("HTTP 502");
  });

  it("keeps rows already read, says it once, and clears it when a read works", () => {
    const list = table("<tr><td>one</td></tr>");
    const state = loadState(list, { title: "No runs", retry: vi.fn() });
    state.failed(new Error("HTTP 500"));
    const first = note();
    state.failed(new Error("HTTP 500"));
    expect(note()).toBe(first);
    expect(document.querySelectorAll(".callout-danger")).toHaveLength(1);
    expect(list.textContent).toBe("one");
    state.ok();
    expect(note()).toBeNull();
  });
});
