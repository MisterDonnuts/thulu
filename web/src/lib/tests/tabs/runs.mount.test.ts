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
const { tab } = await import("./runs");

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
  tab.mount(host, ctx as never);
  return { host, ctl };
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
});
