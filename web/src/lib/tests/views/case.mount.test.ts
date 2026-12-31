// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as TestsApi from "../../tests-api";

vi.mock("../../tests-api", async (orig) => ({
  ...(await orig<typeof TestsApi>()),
  getCasePage: vi.fn(),
  caseListed: vi.fn(() => Promise.resolve(true)),
  runCases: vi.fn(() => Promise.resolve({ id: "b7", status: "queued" })),
}));

const api = await import("../../tests-api");
const { casePage } = await import("../fixtures.test");
const { parseRoute, routeURL } = await import("../router");
const { view } = await import("./case");

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

function mountCase() {
  const ctl = new AbortController();
  let route = parseRoute({ search: "?project=p1", hash: "#case-EV-14" });
  const host = document.createElement("div");
  document.body.append(host);
  let mounted: ReturnType<typeof view.mount> | null = null;
  const ctx = {
    signal: ctl.signal,
    project: null,
    projectId: "p1",
    get route() {
      return route;
    },
    canWrite: true,
    canAdmin: false,
    isPerson: true,
    tz: "UTC",
    go: vi.fn((r: Parameters<typeof routeURL>[0]) => {
      const url = new URL(routeURL({ ...r, project: "p1" }), "http://x");
      route = parseRoute(url);
      mounted?.onRoute?.(route);
    }),
    takeHandoff: vi.fn(() => undefined),
    setTabCount: vi.fn(),
    toast: vi.fn(),
    undoToast: vi.fn(),
    collections: {
      list: vi.fn(() => Promise.resolve([])),
      invalidate: vi.fn(),
      onChange: vi.fn(),
      setMembership: vi.fn(),
    },
    confirmLeave: vi.fn(() => Promise.resolve(true)),
  };
  mounted = view.mount(host, ctx as never);
  return { host, ctx, ctl };
}

describe("case page run squares", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.mocked(api.getCasePage).mockReset();
  });

  it("loads the run a square names", async () => {
    vi.mocked(api.getCasePage).mockImplementation((_ref, _env, runId) => {
      const d = casePage();
      if (runId === "r6" && d.selected)
        d.selected = { ...d.selected, run: { ...d.selected.run, id: "r6" } };
      return Promise.resolve(d);
    });
    const { host, ctl } = mountCase();
    await flush();
    expect(api.getCasePage).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLElement>('[data-tp-run="r6"]')?.click();
    await flush();
    expect(api.getCasePage).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.getCasePage).mock.calls[1][2]).toBe("r6");
    expect(host.querySelector('[data-tp-run="r6"]')?.getAttribute("aria-pressed")).toBe("true");
    ctl.abort();
  });

  it("shows the browser of the run it just started, in place of the last video", async () => {
    const opened: Array<{ url: string; on: Map<string, (e: { data: string }) => void> }> = [];
    class ES {
      readyState = 0;
      on = new Map<string, (e: { data: string }) => void>();
      constructor(public url: string) {
        opened.push(this);
      }
      addEventListener(name: string, fn: (e: { data: string }) => void) {
        this.on.set(name, fn);
      }
      close() {
        this.readyState = 2;
      }
    }
    vi.stubGlobal("EventSource", ES);
    vi.mocked(api.getCasePage).mockImplementation(() => Promise.resolve(casePage()));
    const { host, ctl } = mountCase();
    await flush();
    host.querySelector<HTMLElement>("[data-tp-case-run]")?.click();
    await flush();
    const es = opened.at(-1);
    expect(es?.url).toMatch(/\/evidence\/batches\/b7\/live$/);
    es?.on.get("film_step")?.({ data: '{"index":2,"total":5,"label":"I sign in"}' });
    es?.on.get("frame")?.({ data: "LIVE" });
    expect(host.querySelector("[data-tp-live-step]")?.textContent).toBe(
      "Running the case without the agent · step 2 of 5: I sign in",
    );
    const shot = host.querySelector<HTMLImageElement>(".tp-cplayer img");
    expect(shot?.src).toContain("LIVE");
    expect(host.querySelector("video")).toBeNull();
    const arrive = (w: number, h: number) => {
      Object.defineProperty(shot, "naturalWidth", { value: w, configurable: true });
      Object.defineProperty(shot, "naturalHeight", { value: h, configurable: true });
      shot?.dispatchEvent(new Event("load"));
      return host.querySelector(".tp-cbody-wide") !== null;
    };
    expect(arrive(1440, 900)).toBe(true);
    expect(arrive(390, 844)).toBe(false);
    ctl.abort();
    vi.unstubAllGlobals();
  });

  it("says a key that exists nowhere is missing without asking for its page", async () => {
    vi.mocked(api.caseListed).mockResolvedValueOnce(false);
    const { host, ctl } = mountCase();
    await flush();
    expect(api.caseListed).toHaveBeenCalledWith("EV-14");
    expect(api.getCasePage).not.toHaveBeenCalled();
    expect(host.textContent).toContain("EV-14");
    expect(host.querySelector(".tp-case")).toBeNull();
    ctl.abort();
  });
});
