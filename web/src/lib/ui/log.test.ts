// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { forgetFolds } from "./fold";
import {
  bindLogs,
  forgetLogs,
  LOG_CHANGE,
  logHTML,
  logLines,
  revealLogEntry,
  tablePartHTML,
  type LogEntry,
  type LogOptions,
} from "./log";

const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString();
const entry = (key: string, over: Partial<LogEntry> = {}): LogEntry => ({
  key,
  at: at(27, 9),
  title: `entry ${key}`,
  ...over,
});
const many = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => entry(String(from + i + 1)));

function draw(o: Partial<Extract<LogOptions, { entries: LogEntry[] }>>): void {
  document.body.innerHTML = logHTML({ key: "wakes", label: "Wake-ups", entries: [], ...o });
}
const all = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const one = (sel: string) => all(sel)[0];

beforeAll(() => bindLogs(document));
afterEach(() => {
  forgetFolds();
  forgetLogs();
});

describe("logLines", () => {
  it("folds repeats in a row, and only within a day", () => {
    const e = (key: string, day: number, same?: string) => entry(key, { at: at(day, 9), same });
    const lines = logLines([
      e("a", 28, "x"),
      e("b", 28, "x"),
      e("c", 27, "x"),
      e("d", 27),
      e("e", 27),
    ]);
    expect(lines.map((l) => [l.entry.key, l.rest.length])).toEqual([
      ["a", 1],
      ["c", 0],
      ["d", 0],
      ["e", 0],
    ]);
  });
});

describe("log", () => {
  it("writes a day once and escapes what it shows", () => {
    draw({ entries: [entry("1", { title: "<b>x</b>", detail: "<i>y</i>" }), entry("2")] });
    expect(all(".log-day").map((d) => d.textContent !== "")).toEqual([true, false]);
    expect(one(".log-title").textContent).toBe("<b>x</b>");
    expect(one(".log-teaser").innerHTML).not.toContain("<i>");
  });

  it("opens only what has more to show", () => {
    draw({ entries: [entry("1", { detail: "short" }), entry("2", { detail: "a\nb" })] });
    expect(all("button.log-row")).toHaveLength(1);
    one("button.log-row").click();
    expect(one(".log-body").hidden).toBe(false);
    expect(one(".log-text").textContent).toBe("a\nb");
  });

  it("says what the repeats share once, and each one when they differ", () => {
    const e = (key: string, detail: string) => entry(key, { same: "x", detail });
    draw({ key: "alike", entries: [e("b", "no credit"), e("a", "no credit")] });
    expect(all(".log-body .log-text").map((n) => n.textContent)).toEqual(["no credit"]);
    expect(all(".log-repeat-text").map((n) => n.textContent)).toEqual(["", ""]);
    draw({ key: "differ", entries: [e("b", "one"), e("a", "two")] });
    expect(all(".log-body .log-text")).toHaveLength(0);
    expect(all(".log-repeat-text").map((n) => n.textContent)).toEqual(["one", "two"]);
  });

  it("keeps a group open when a newer repeat arrives", () => {
    const e = (key: string) => entry(key, { same: "x" });
    draw({ entries: [e("2"), e("1")] });
    expect(one(".log-row").textContent).toContain("×2");
    one("button.log-row").click();
    draw({ entries: [e("3"), e("2"), e("1")] });
    expect(one(".log-body").hidden).toBe(false);
    expect(all(".log-repeat")).toHaveLength(3);
  });

  it("shows ten, then more, then less", () => {
    draw({ entries: many(25) });
    expect(all(".log-entry")).toHaveLength(10);
    one("[data-log-more]").click();
    expect(all(".log-entry")).toHaveLength(20);
    one("[data-log-more]").click();
    expect(all(".log-entry")).toHaveLength(25);
    expect(one("[data-log-more]")).toBeUndefined();
    one("[data-log-less]").click();
    expect(all(".log-entry")).toHaveLength(10);
  });

  it("asks the server for older entries and keeps them on a repaint", async () => {
    const loadMore = vi.fn(() => Promise.resolve({ entries: many(5, 10), more: false }));
    const o = { entries: many(10), loadMore, more: true };
    draw(o);
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(all(".log-entry")).toHaveLength(15));
    expect(loadMore).toHaveBeenCalledWith(expect.objectContaining({ key: "10" }));
    expect(one("[data-log-more]")).toBeUndefined();
    draw({ ...o, entries: [entry("new"), ...many(9)] });
    const keys = all(".log-entry").map((e) => e.dataset.logEntry);
    expect(keys).toEqual(["new", ...many(15).map((e) => e.key)].map((k) => `wakes:${k}`));
  });

  it("starts over when nothing it held is still there", async () => {
    const loadMore = vi.fn().mockResolvedValue({ entries: many(5, 10), more: false });
    const o = { more: true, loadMore };
    draw({ ...o, entries: many(10) });
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(all(".log-entry")).toHaveLength(15));
    draw({ ...o, entries: many(10, 50) });
    expect(all(".log-entry")).toHaveLength(10);
    expect(one("[data-log-more]")).toBeDefined();
  });

  it("says when older entries did not load and lets you try again", async () => {
    draw({ entries: many(10), more: true, loadMore: () => Promise.reject(new Error("x")) });
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(one(".log-failed")).toBeDefined());
    expect(one("[data-log-more]").hasAttribute("disabled")).toBe(false);
  });

  it("says when the server keeps only the last ones", () => {
    draw({ entries: many(5), cut: 5 });
    expect(one(".log-note").textContent).toContain("5");
    draw({ entries: many(4), cut: 5 });
    expect(one(".log-note")).toBeUndefined();
  });

  it("closes whole from its title and stays closed", () => {
    draw({ entries: many(2), title: "Wake-ups" });
    one(".sec-toggle").click();
    draw({ entries: many(3), title: "Wake-ups" });
    expect(one(".log-box").hidden).toBe(true);
  });

  it("tells the page each time a person changes what it shows", () => {
    const heard = vi.fn();
    document.body.addEventListener(LOG_CHANGE, heard);
    draw({ entries: [entry("a", { detail: "a\nb" }), ...many(12)] });
    one("button.log-row").click();
    one("[data-log-more]").click();
    one("[data-log-less]").click();
    document.body.removeEventListener(LOG_CHANGE, heard);
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("goes to an entry further down than the ones shown, and opens it", () => {
    draw({ entries: [...many(13), entry("far", { detail: "a\nb" }), ...many(10, 20)] });
    const el = revealLogEntry("wakes", "far");
    expect(el?.dataset.logEntry).toBe("wakes:far");
    expect(el?.querySelector<HTMLElement>(".log-body")?.hidden).toBe(false);
    expect(all(".log-entry")).toHaveLength(20);
    expect(revealLogEntry("wakes", "gone")).toBeNull();
  });

  it("focuses the first new row, never an action of it", async () => {
    const withAction = (e: LogEntry): LogEntry => ({
      ...e,
      actionsHTML: `<button type="button" data-retry>Retry</button>`,
    });
    const rows = many(25).map(withAction);
    draw({ entries: rows.slice(0, 15), more: true, loadMore: () => Promise.resolve(page) });
    const page = { entries: rows.slice(15), more: false };
    const focused = () => document.activeElement?.closest<HTMLElement>(".log-entry")?.dataset;
    one("[data-log-more]").click();
    expect(document.activeElement?.className).toBe("log-row");
    expect(focused()?.logEntry).toBe("wakes:11");
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(all(".log-entry")).toHaveLength(25));
    expect(document.activeElement?.className).toBe("log-row");
    expect(focused()?.logEntry).toBe("wakes:16");
  });

  it("keeps the focus in the log when the next page brings no new row", async () => {
    const o = { entries: many(10), more: true };
    draw({ ...o, loadMore: () => Promise.resolve({ entries: [], more: true }) });
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(one("[data-log-more]").hasAttribute("disabled")).toBe(false));
    expect(document.activeElement).toBe(one("[data-log-more]"));
    draw({ ...o, key: "end", loadMore: () => Promise.resolve({ entries: [], more: false }) });
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(one("[data-log-more]")).toBeUndefined());
    expect(document.activeElement).toBe(all(".log-row").at(-1));
  });

  it("forgets what it held when the page is left, for a log that keeps the older ones itself", async () => {
    const loadMore = () =>
      Promise.resolve({
        entries: many(5, 10).map((e) => ({ ...e, title: "running" })),
        more: false,
      });
    const o = { entries: many(10), more: true, loadMore };
    draw(o);
    one("[data-log-more]").click();
    await vi.waitFor(() => expect(all(".log-entry")).toHaveLength(15));
    document.dispatchEvent(new Event("astro:after-swap"));
    draw(o);
    expect(document.body.textContent).not.toContain("running");
    expect(one("[data-log-more]")).toBeDefined();
  });
});

describe("tablePartHTML", () => {
  const table = (n: number) => {
    document.body.innerHTML = tablePartHTML(
      [{ label: "Tool" }],
      Array.from({ length: n }, (_, i) => ({ cells: [`row ${i + 1}`] })),
      { step: 10 },
    );
  };
  const shown = () => all("tbody > tr").filter((r) => !r.hidden).length;

  it("shows a step of its rows at a time and says how many are left", () => {
    table(25);
    expect(shown()).toBe(10);
    one("[data-log-more]").click();
    expect(shown()).toBe(20);
    expect(document.activeElement?.textContent).toBe("row 11");
    expect(one("[data-log-more]").textContent).toContain("5");
    one("[data-log-more]").click();
    expect(shown()).toBe(25);
    expect(one("[data-log-more]")).toBeUndefined();
    expect(document.activeElement?.textContent).toBe("row 21");
    one("[data-log-less]").click();
    expect(shown()).toBe(10);
    expect(document.activeElement).toBe(one("[data-log-more]"));
  });

  it("has no foot when every row fits", () => {
    table(10);
    expect(shown()).toBe(10);
    expect(one(".log-foot")).toBeUndefined();
  });
});
