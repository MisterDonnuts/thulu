// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as TestsApi from "../../tests-api";

vi.mock("../../tests-api", async (orig) => ({
  ...(await orig<typeof TestsApi>()),
  listBatches: vi.fn(),
  listEnvironments: vi.fn(),
  getSummary: vi.fn(),
}));

const api = await import("../../tests-api");
const { batch } = await import("../fixtures.test");
const { parseRoute } = await import("../router");
const { runsFoot, tab } = await import("./runs");

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

function mountRuns(search: string, projectId: string) {
  const ctl = new AbortController();
  const host = document.createElement("div");
  document.body.append(host);
  const ctx = {
    signal: ctl.signal,
    project: null,
    projectId,
    route: parseRoute({ search, hash: "" }),
    canWrite: true,
    canAdmin: false,
    isPerson: true,
    tz: "UTC",
    go: vi.fn(),
    takeHandoff: vi.fn(() => undefined),
    setTabCount: vi.fn(),
    toast: vi.fn(),
    undoToast: vi.fn(),
    collections: {
      list: vi.fn(() => Promise.resolve([{ id: "c9", name: "Smoke" }])),
      invalidate: vi.fn(),
      onChange: vi.fn(),
      setMembership: vi.fn(),
    },
    confirmLeave: vi.fn(() => Promise.resolve(true)),
  };
  const mounted = tab.mount(host, ctx as never);
  return { host, ctl, mounted };
}

const someBatches = {
  batches: [batch()],
  counts: { all: 1, staging: 1, production: 0, branches: 0 },
};

describe("Corridas mount", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.mocked(api.listBatches).mockReset();
  });

  it("asks for batches without a project on Sin proyecto", async () => {
    vi.mocked(api.listBatches).mockResolvedValue(someBatches);
    const { ctl } = mountRuns("?project=none&tab=runs", "none");
    await flush();
    expect(vi.mocked(api.listBatches).mock.calls[0][0]?.project_id).toBe("none");
    ctl.abort();
  });

  it("names a filter on a collection that has not run", async () => {
    vi.mocked(api.listBatches).mockResolvedValue({
      batches: [],
      counts: { all: 0, staging: 0, production: 0, branches: 0 },
    });
    vi.mocked(api.listEnvironments).mockResolvedValue({
      environments: [{ id: "e9", name: "prod", display_name: "E2E prod", kind: "project" }],
    } as never);
    const { host, ctl } = mountRuns(
      "?project=p1&tab=runs&collection_id=c9&environment_id=e9",
      "p1",
    );
    await flush();
    expect(host.querySelector(".tp-runs-filter")?.textContent).toContain("Smoke");
    ctl.abort();
  });

  const many = (n: number) => ({
    batches: Array.from({ length: n }, (_, i) => batch({ id: `b${i}` })),
    counts: { all: 120, staging: 120, production: 0, branches: 0 },
  });
  const rows = (host: HTMLElement) => host.querySelectorAll("tbody tr").length;
  const more = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-log-more]");

  it("shows the runs past the first fifty, and keeps them when the tab reads again", async () => {
    vi.mocked(api.listBatches).mockImplementation((p) => Promise.resolve(many(p?.limit ?? 0)));
    const { host, ctl, mounted } = mountRuns("?project=p1&tab=runs", "p1");
    await flush();
    expect(rows(host)).toBe(50);
    more(host)?.click();
    await flush();
    expect(rows(host)).toBe(100);
    mounted.refresh?.();
    await flush();
    expect(rows(host)).toBe(100);
    ctl.abort();
  });

  it("says that the next runs did not come, and keeps the ones on screen", async () => {
    vi.mocked(api.listBatches).mockResolvedValueOnce(many(50));
    const { host, ctl } = mountRuns("?project=p1&tab=runs", "p1");
    await flush();
    vi.mocked(api.listBatches).mockRejectedValueOnce(new Error("HTTP 500"));
    more(host)?.click();
    await flush();
    expect(rows(host)).toBe(50);
    expect(host.querySelector(".log-failed")).not.toBeNull();
    ctl.abort();
  });

  it("does not show the rows of the last filter under a filter that could not be read", async () => {
    vi.mocked(api.listBatches).mockResolvedValueOnce(many(50));
    const { host, ctl, mounted } = mountRuns("?project=p1&tab=runs", "p1");
    await flush();
    vi.mocked(api.listBatches).mockRejectedValueOnce(new Error("HTTP 500"));
    mounted.onRoute?.(parseRoute({ search: "?project=p1&tab=runs&where=production", hash: "" }));
    await flush();
    expect(rows(host)).toBe(0);
    expect(host.textContent).toContain("HTTP 500");
    expect(host.querySelector("[data-tp-where]")).not.toBeNull();
    ctl.abort();
  });
});

describe("runsFoot", () => {
  it("offers what is left, and says where the list ends when the server sends no more", () => {
    expect(runsFoot(50, 120, 50)).toEqual({ left: 70, step: 50 });
    expect(runsFoot(120, 120, 150)).toEqual({});
    expect(runsFoot(500, 900, 500)).toEqual({ cut: 500 });
    expect(runsFoot(12, 30, 50)).toEqual({ cut: 12 });
  });
});
