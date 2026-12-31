// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { api } from "./api";
import type { InitRevision } from "./init-script";
import { mountInitScript } from "./init-script-panel";

afterEach(() => vi.restoreAllMocks());

it("reaches the versions of the script past the first page", async () => {
  const all: InitRevision[] = Array.from({ length: 120 }, (_, i) => ({
    revision: 120 - i,
    author_kind: "user",
    author_label: "ana",
    size: 10,
    created_at: "2026-12-01T10:00:00Z",
  }));
  vi.spyOn(api, "get").mockRejectedValue(new Error("no script"));
  const page = vi.spyOn(api, "page").mockImplementation((path: string) => {
    const from = Number(new URLSearchParams(path.split("?")[1]).get("cursor"));
    const data = all.slice(from, from + 100);
    return Promise.resolve({ data: data as never, cursor: from ? "" : "100" });
  });
  const host = document.createElement("div");
  const historyBtn = document.createElement("button");
  const saveBtn = document.createElement("button");
  mountInitScript({ host, historyBtn, saveBtn, projectID: "p1", toast: () => undefined });
  await vi.waitFor(() => expect(host.textContent).toContain("no script"));
  historyBtn.click();
  await vi.waitFor(() => expect(host.querySelectorAll("[data-rev]")).toHaveLength(100));
  expect(page.mock.calls[0][0]).toBe("/projects/p1/init-script/revisions?limit=100&cursor=");
  host.querySelector<HTMLButtonElement>("[data-log-more]")?.click();
  await vi.waitFor(() => expect(host.querySelectorAll("[data-rev]")).toHaveLength(120));
  expect(host.querySelector("[data-log-more]")).toBeNull();
});
