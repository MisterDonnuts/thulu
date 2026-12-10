// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TabDef } from "./context";
import { parseRoute } from "./router";
import { caseKeyListed } from "../tests-api";
import {
  exportOf,
  goMode,
  missingHeadHTML,
  projectGate,
  projectHeadHTML,
  projectKnown,
  registryOf,
  revealActiveTab,
  showZeroCounts,
  tabCounts,
  testsToasts,
  UNDO_MS,
} from "./shell";

const tab = (id: string) => ({ id, mount: () => ({ destroy: vi.fn() }) }) as unknown as TabDef;

describe("registryOf", () => {
  it("keys modules by their own id and skips tests and files without the export", () => {
    const reg = registryOf({
      "./tabs/collections.ts": tab("collections"),
      "./tabs/collections.test.ts": tab("nope"),
      "./tabs/helpers.ts": undefined,
      "./tabs/review.ts": tab("review"),
    });
    expect([...reg.keys()]).toEqual(["collections", "review"]);
  });

  it("reads the named export of each module and leaves a module without it undefined", () => {
    const review = tab("review");
    const mods = exportOf<"tab", TabDef>(
      { "./tabs/review.ts": { tab: review }, "./tabs/x.ts": {} },
      "tab",
    );
    expect(mods).toEqual({ "./tabs/review.ts": review, "./tabs/x.ts": undefined });
    expect([...registryOf(mods).keys()]).toEqual(["review"]);
  });
});

describe("testsToasts", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("offers Undo for 6 s on the app's toast stack and reports a failed undo", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="toast-stack"></div>';
    const { undoToast } = testsToasts(new AbortController().signal);
    const undo = vi.fn().mockRejectedValue(new Error("Too late"));
    undoToast("Added EV-3 to Smoke.", undo);
    const btn = document.querySelector<HTMLButtonElement>("#toast-stack .toast-action");
    expect(btn?.textContent).toBe("Undo");
    expect(document.querySelector("#toast-stack .toast.ok")?.textContent).toContain(
      "Added EV-3 to Smoke.",
    );
    btn?.click();
    expect(undo).toHaveBeenCalledTimes(1);
    vi.runAllTicks();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector("#toast-stack .toast.err")?.textContent).toContain("Too late");
    expect(UNDO_MS).toBe(6000);
  });

  it("closes the undo toast when the caller's dismiss signal aborts", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="toast-stack"></div>';
    const dismiss = new AbortController();
    testsToasts(new AbortController().signal).undoToast("Discarded TC-1.", vi.fn(), dismiss.signal);
    const toast = document.querySelector("#toast-stack .toast.ok");
    expect(toast?.classList.contains("fade")).toBe(false);
    dismiss.abort();
    expect(toast?.classList.contains("fade")).toBe(true);
    vi.advanceTimersByTime(300);
    expect(document.querySelector("#toast-stack .toast.ok")).toBeNull();
  });

  it("writes a plain toast in the kind asked", () => {
    document.body.innerHTML = '<div id="toast-stack"></div>';
    testsToasts(new AbortController().signal).toast("Saved", "warn");
    expect(document.querySelector("#toast-stack .toast.warn")?.textContent).toContain("Saved");
  });
});

describe("project head", () => {
  const entry = {
    id: "p1",
    name: "shop-web",
    tasks_with_tests: 5,
    library_cases: 0,
    collections: 2,
    candidates_pending: 0,
    shared: [],
  };

  it("shows a zero count on the counted tabs", () => {
    const d = document.createElement("div");
    const r = parseRoute({ search: "?project=p1", hash: "" });
    d.innerHTML = projectHeadHTML(r, entry as never);
    const lib = d.querySelector<HTMLElement>("#tp-tab-library-count");
    expect(lib?.hidden).toBe(true);
    showZeroCounts(d, { library: 0, collections: 2, review: 0 });
    expect(lib?.hidden).toBe(false);
    expect(lib?.textContent).toBe("0");
    expect(d.querySelector<HTMLElement>("#tp-tab-review-count")?.hidden).toBe(false);
  });

  it("counts Sin proyecto's tabs from the landing's unassigned block and gives it a line", () => {
    const none = { library_cases: 1, collections: 0 };
    expect(tabCounts(null, none)).toEqual({ library: 1, collections: 0 });
    expect(tabCounts(null)).toEqual({});
    const d = document.createElement("div");
    const r = parseRoute({ search: "?project=none", hash: "" });
    d.innerHTML = projectHeadHTML(r, null, none);
    expect(d.querySelector("#tp-tab-library-count")?.textContent).toBe("1");
    expect(d.querySelector(".tp-head-sub")?.textContent).toBe(
      "Cases and collections that belong to no project",
    );
    showZeroCounts(d, tabCounts(null, none));
    expect(d.querySelector<HTMLElement>("#tp-tab-collections-count")?.hidden).toBe(false);
  });

  it("scrolls the strip, not the page, to the active tab", () => {
    const list = document.createElement("div");
    list.innerHTML =
      '<button aria-selected="false"></button><button aria-selected="true"></button>';
    const on = list.children[1] as HTMLElement;
    Object.defineProperty(list, "scrollWidth", { value: 600 });
    Object.defineProperty(list, "clientWidth", { value: 390 });
    let left = 0;
    Object.defineProperty(list, "scrollLeft", {
      get: () => left,
      set: (v: number) => {
        left = v;
      },
    });
    list.getBoundingClientRect = () => ({ left: 0, right: 390, width: 390 }) as DOMRect;
    on.getBoundingClientRect = () => ({ left: 450, right: 550, width: 100 }) as DOMRect;
    revealActiveTab(list);
    expect(list.scrollLeft).toBe(305);
  });
});

describe("goMode", () => {
  it("replaces inside the mount unless the caller wants an entry of its own", () => {
    expect(goMode(true, undefined)).toBe("replace");
    expect(goMode(true, true)).toBe("replace");
    expect(goMode(true, false)).toBe("push");
    expect(goMode(false, undefined)).toBe("push");
    expect(goMode(false, true)).toBe("replace");
  });
});

describe("projectGate", () => {
  const r = (q: string, hash = "") => parseRoute({ search: q, hash });

  it("mounts the landing, Sin proyecto and a listed project at once", () => {
    expect(projectGate(r(""), false, undefined)).toBe("ok");
    expect(projectGate(r("?project=none"), false, undefined)).toBe("ok");
    expect(projectGate(r("?project=p1"), true, undefined)).toBe("ok");
  });

  it("asks the daemon about an unlisted id once and then trusts the answer", () => {
    expect(projectGate(r("?project=deadbeef&tab=collections"), false, undefined)).toBe("probe");
    expect(projectGate(r("?project=deadbeef"), false, "missing")).toBe("missing");
    expect(projectGate(r("?project=newproj"), false, "ok")).toBe("ok");
  });

  it("leaves the case page to find the case's own project", () => {
    expect(projectGate(r("?project=deadbeef", "#case-EV-1"), false, "missing")).toBe("ok");
  });

  it("tells a missing project and a missing case key from lists that answer 200", () => {
    expect(projectKnown([{ id: "p1" }, { id: "p2" }], "p2")).toBe(true);
    expect(projectKnown([{ id: "p1" }], "deadbeefdeadbeef")).toBe(false);
    expect(projectKnown(null, "p1")).toBe(false);
    // The case list searches by substring: EV-1 also finds EV-10, which is not EV-1.
    expect(caseKeyListed([{ key: "EV-10" }, { key: "EV-1" }], "EV-1")).toBe(true);
    expect(caseKeyListed([{ key: "EV-10" }], "EV-1")).toBe(false);
    expect(caseKeyListed(null, "EV-999")).toBe(false);
  });

  it("draws a head without the raw id or tabs for a missing project", () => {
    const html = missingHeadHTML();
    expect(html).toContain("Tests");
    expect(html).toContain('href="/tests/"');
    expect(html).not.toContain("tp-tabs");
  });
});
