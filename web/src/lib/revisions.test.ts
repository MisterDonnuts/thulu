// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "./api";
import { renderHistory, restoreMode, revisionAction, type Revision } from "./revisions";

const rev = (over: Partial<Revision>): Revision => ({
  id: 1,
  kind: "agent",
  owner: "developer",
  path: "prompts/main.md",
  action: "updated",
  created_at: "2026-10-05T10:00:00Z",
  ...over,
});

describe("restoreMode", () => {
  it("resets to what a revision wrote", () => {
    expect(restoreMode(rev({ sha256: "abc" }))).toBe("reset");
  });

  it("can only undo a deletion, which wrote nothing", () => {
    expect(restoreMode(rev({ action: "deleted", prev_sha256: "abc" }))).toBe("revert");
  });
});

describe("revisionAction", () => {
  it("labels each action and falls back to an edit", () => {
    const labels = ["created", "updated", "deleted", "restored", "weird"].map((action) =>
      revisionAction(rev({ action })),
    );
    expect(new Set(labels.slice(0, 4)).size).toBe(4);
    expect(labels[4]).toBe(labels[1]);
  });
});

describe("renderHistory", () => {
  afterEach(() => vi.restoreAllMocks());

  it("draws Back and Restore with the shared button classes", async () => {
    vi.spyOn(api, "page").mockResolvedValue({
      data: [rev({ id: 2, sha256: "b" }), rev({ sha256: "a" })],
      cursor: "",
    });
    vi.spyOn(api, "getText").mockResolvedValue("body");
    const host = document.createElement("div");
    const noop = () => undefined;
    await renderHistory({
      host,
      base: "/skills/notes",
      path: "SKILL.md",
      onBack: noop,
      onRestored: noop,
      toast: noop,
    });
    expect(host.querySelector("[data-rev-back]")?.className).toBe("btn btn-sm");
    host.querySelector<HTMLButtonElement>('[data-rev="1"]')?.click();
    await vi.waitFor(() => expect(host.querySelector("[data-rev-restore]")).not.toBeNull());
    expect(host.querySelector("[data-rev-restore]")?.className).toBe("btn btn-primary btn-sm");
  });

  it("reaches the revisions past the first page and compares them with the newest", async () => {
    const all = Array.from({ length: 130 }, (_, i) => rev({ id: 130 - i, sha256: "a" }));
    const page = vi.spyOn(api, "page").mockImplementation((path: string) => {
      const after = new URLSearchParams(path.split("?")[1]).get("cursor");
      const from = after ? Number(after) : 0;
      const data = all.slice(from, from + 100);
      return Promise.resolve({ data: data as never, cursor: from + 100 < 130 ? "100" : "" });
    });
    vi.spyOn(api, "getText").mockResolvedValue("body");
    const host = document.createElement("div");
    const noop = () => undefined;
    const o = { host, path: "a b.md", onBack: noop, onRestored: noop, toast: noop };
    await renderHistory({ ...o, base: "/skills/notes" });
    expect(page.mock.calls[0][0]).toBe("/skills/notes/revisions?path=a%20b.md&limit=100&cursor=");
    expect(host.querySelectorAll("[data-rev]")).toHaveLength(100);
    host.querySelector<HTMLButtonElement>("[data-log-more]")?.click();
    await vi.waitFor(() => expect(host.querySelectorAll("[data-rev]")).toHaveLength(130));
    expect(host.querySelector("[data-log-more]")).toBeNull();
    host.querySelector<HTMLButtonElement>('[data-rev="129"]')?.click();
    await vi.waitFor(() => expect(host.querySelector("[data-rev-restore]")).not.toBeNull());
  });

  it("says when the history could not be read", async () => {
    vi.spyOn(api, "page").mockRejectedValue(new Error("down"));
    const host = document.createElement("div");
    const noop = () => undefined;
    await renderHistory({
      host,
      base: "/x",
      path: "a",
      onBack: noop,
      onRestored: noop,
      toast: noop,
    });
    expect(host.querySelector("[data-rev-list]")?.textContent).toContain("down");
  });
});
