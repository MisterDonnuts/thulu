// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  runners: [] as unknown[],
  down: false,
  profiles: [] as unknown[] | null,
  calls: [] as string[],
}));
const page = vi.hoisted(() => ({ now: new AbortController() }));

vi.mock("./api", () => ({
  ApiError: class extends Error {},
  api: {
    get: (path: string) => {
      db.calls.push(`GET ${path}`);
      if (path === "/runners")
        return db.down ? Promise.reject(new Error("offline")) : Promise.resolve(db.runners);
      if (path === "/llm-profiles")
        return db.profiles
          ? Promise.resolve({ profiles: db.profiles })
          : Promise.reject(new Error("admin only"));
      return Promise.resolve(path.endsWith("/repos") ? { reported: true, roots: [] } : []);
    },
    post: (path: string) => {
      db.calls.push(`POST ${path}`);
      return Promise.resolve({ token: "tok", id: "t1" });
    },
  },
}));
vi.mock("./page", async (original) => ({
  ...(await original<typeof PageModule>()),
  pageSignal: () => page.now.signal,
}));

import { t } from "../i18n";
import type * as PageModule from "./page";
import { loadRunnersPanel, stopRunnersPanel } from "./runners";

const asked = (path: string) => db.calls.filter((c) => c === path).length;

function visit(): HTMLElement {
  page.now.abort();
  page.now = new AbortController();
  document.body.innerHTML = '<div id="runners-slot"></div>';
  return document.getElementById("runners-slot") as HTMLElement;
}
const add = async (slot: HTMLElement) => {
  slot.querySelector<HTMLButtonElement>("[data-runner-add]")?.click();
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  db.runners = [];
  db.down = false;
  db.profiles = [];
  db.calls = [];
});
afterEach(() => {
  stopRunnersPanel();
  vi.useRealTimers();
});

describe("the machines panel across pages", () => {
  it("answers its buttons on every visit, not only the first", async () => {
    await loadRunnersPanel(visit());
    const again = visit();
    await loadRunnersPanel(again);
    await add(again);
    expect(asked("POST /runners/tokens")).toBe(1);
  });

  it("stops asking for the new machine when the page is left", async () => {
    const slot = visit();
    await loadRunnersPanel(slot);
    await add(slot);
    await vi.advanceTimersByTimeAsync(3000);
    const before = asked("GET /runners");
    expect(before).toBeGreaterThan(1);
    visit();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked("GET /runners")).toBe(before);
  });

  it("goes on waiting when the person comes back with the token still on screen", async () => {
    const slot = visit();
    await loadRunnersPanel(slot);
    await add(slot);
    const back = visit();
    await loadRunnersPanel(back);
    expect(back.querySelector(".runner-setup")).not.toBeNull();
    db.runners = [{ id: "r1", name: "mac", created_at: "2026-01-01T00:00:00Z", online: true }];
    await vi.advanceTimersByTimeAsync(3000);
    expect(back.querySelector(".runner-setup")).toBeNull();
    expect(back.textContent).toContain("mac");
  });
});

describe("machines that cannot be read", () => {
  it("does not say there are none, and reads them again when asked", async () => {
    db.down = true;
    const slot = visit();
    await loadRunnersPanel(slot);
    expect(slot.querySelector(".callout-danger")).not.toBeNull();
    expect(slot.textContent).not.toContain(t("lib.runners.empty.title"));
    db.down = false;
    slot.querySelector<HTMLButtonElement>("[data-runner-retry]")?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(slot.textContent).toContain(t("lib.runners.empty.title"));
    expect(slot.querySelector("[data-runner-retry]")).toBeNull();
  });
});

describe("the account signed in on a machine", () => {
  const mac = { id: "r1", name: "mac", created_at: "2026-01-01T00:00:00Z", online: true };
  const state = {
    engine: "claude-code",
    installed: true,
    logged_in: true,
    email: "ada@example.com",
    org: "R&D",
  };
  const profile = (over: object = {}) => ({
    id: "p1",
    name: "on-mac",
    engine: "claude-code",
    runner_id: "r1",
    engine_state: state,
    ...over,
  });
  const text = async () => {
    const slot = visit();
    await loadRunnersPanel(slot);
    return slot.textContent;
  };

  beforeEach(() => {
    db.runners = [mac, { ...mac, id: "r2", name: "linux" }];
  });

  it("is named once in its machine's row, with the organization", async () => {
    db.profiles = [profile(), profile({ id: "p2", name: "mac-fast" })];
    const line = "Claude Code account: ada@example.com · R&D";
    expect((await text()).split(line)).toHaveLength(2);
  });

  it("is left out when the engine has no session there", async () => {
    db.profiles = [profile({ engine_state: { ...state, logged_in: false } })];
    expect(await text()).not.toContain("ada@example.com");
  });

  it("does not hold back the machines for a role that cannot read the profiles", async () => {
    db.profiles = null;
    const out = await text();
    expect(out).toContain("mac");
    expect(out).not.toContain("account:");
  });
});
