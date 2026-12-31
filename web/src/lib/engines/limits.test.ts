// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("../api", async (original) => ({ ...(await original<typeof ApiModule>()), api: net }));
vi.mock("../auth", () => ({ sessionInfo: () => Promise.resolve({ role: "admin" }) }));

import type * as ApiModule from "../api";
import { ApiError } from "../api";
import type { Entitlements } from "../plan";
import {
  durationText,
  extraCapRow,
  limitFold,
  mountLimits,
  runLimitRow,
  turnsLimitRow,
  type LimitRow,
  type WorkspaceLimit,
} from "./limits";

const run: WorkspaceLimit = { value: null, default: 240, ceiling: 1440, effective: 240 };
const turns: WorkspaceLimit = { value: null, default: 5, ceiling: 20, effective: 5 };
const settle = vi.fn();

const refuses = (row: LimitRow, raws: string[]) => {
  for (const raw of raws) expect(row.parse(raw), raw).toHaveProperty("error");
};

describe("durationText", () => {
  it("writes hours and minutes, and names no limit for 0", () => {
    expect([0, 45, 60, 90, 1440].map(durationText)).toEqual([
      "no limit",
      "45 min",
      "1 h",
      "1 h 30 min",
      "24 h",
    ]);
  });
});

describe("time per run", () => {
  it("says where the limit comes from", () => {
    expect(runLimitRow(run, settle).now).toBe("4 h, the install's own");
    expect(runLimitRow({ ...run, value: 90, effective: 90 }, settle).now).toContain("1 h 30 min");
    const capped = runLimitRow({ ...run, value: 300, ceiling: 120, effective: 120 }, settle).now;
    expect(capped).toContain("5 h");
    expect(capped).toContain("2 h");
  });

  it("offers the way back only from a value of its own", () => {
    expect(runLimitRow(run, settle).reset).toBeUndefined();
    expect(runLimitRow({ ...run, value: 90 }, settle).reset).toBeTruthy();
  });

  it("takes whole minutes from 1 to the ceiling", () => {
    const row = runLimitRow(run, settle);
    expect(row.parse(" 45 ")).toBe(45);
    expect(row.parse("1440")).toBe(1440);
    refuses(row, ["", "0", "-3", "1441", "1.5", "abc"]);
  });
});

describe("replies in a row between agents", () => {
  it("names the default or the workspace's own number", () => {
    expect(turnsLimitRow(turns, settle).now).toBe("5 per thread, the default");
    const own = turnsLimitRow({ ...turns, value: 8, effective: 8 }, settle);
    expect(own.now).toContain("8 per thread");
    expect(own.reset).toBe("Go back to 5");
  });

  it("takes whole numbers from 1 to 20", () => {
    const row = turnsLimitRow(turns, settle);
    expect(row.parse("20")).toBe(20);
    refuses(row, ["", "0", "21", "2.5"]);
  });
});

describe("extra hours", () => {
  const plan: Entitlements = {
    plan: "starter",
    seat_limit: 4,
    concurrency_limit: 2,
    hour_quota_monthly: 200,
    storage_quota_bytes: 0,
    extra_hours_cap_usd: 20,
  };

  it("reads the cap and takes 0 as off", () => {
    expect(extraCapRow(plan, settle).now).toBe("Up to $20 a month");
    const off = extraCapRow({ ...plan, extra_hours_cap_usd: 0 }, settle);
    expect(off.now).toBe("Off");
    expect(off.parse("0")).toBe(0);
    refuses(off, ["-1", "20000", ""]);
  });
});

describe("limitFold", () => {
  it("is read-only for who cannot change it", () => {
    const row = turnsLimitRow({ ...turns, value: 8 }, settle);
    expect(limitFold(row, true).bodyHTML).toContain('data-reset="turns"');
    const locked = limitFold(row, false).bodyHTML;
    expect(locked).toMatch(/id="limit-turns"[^>]*disabled/);
    expect(locked).not.toContain("<button");
  });
});

describe("the limits section", () => {
  let section: HTMLElement;
  let host: HTMLElement;
  let answers: Record<string, unknown>;

  const mount = async () => {
    const limits = mountLimits(section, host, { toast: vi.fn() });
    await limits.refresh();
    return limits;
  };
  const retry = () => section.querySelector<HTMLButtonElement>("[data-load-retry]");

  beforeEach(() => {
    answers = {
      "/workspace-settings": { "agent.max_run_minutes": run, agent_turns_per_thread: turns },
      "/entitlements": null,
    };
    net.get.mockImplementation((path: string) => {
      const a = answers[path];
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    });
    document.body.innerHTML = "<section hidden><h2>Limits</h2><div></div></section>";
    section = document.querySelector("section") as HTMLElement;
    host = section.querySelector("div") as HTMLElement;
  });

  it("says that the read failed and tries again", async () => {
    const view = answers["/workspace-settings"];
    answers["/workspace-settings"] = new ApiError(500, "database is down");
    await mount();
    expect(section.hidden).toBe(false);
    expect(host.textContent).toContain("database is down");
    answers["/workspace-settings"] = view;
    retry()?.click();
    await vi.waitFor(() => expect(host.querySelectorAll("form")).toHaveLength(2));
    expect(retry()).toBeNull();
  });

  it("keeps the limits it could read when the plan's read fails", async () => {
    answers["/entitlements"] = new ApiError(500, "no plan");
    await mount();
    expect(host.querySelectorAll("form")).toHaveLength(2);
    expect(section.textContent).toContain("no plan");
  });

  it("keeps what it had read when a later read fails", async () => {
    const limits = await mount();
    answers["/workspace-settings"] = new ApiError(500, "database is down");
    await limits.refresh();
    expect(host.querySelectorAll("form")).toHaveLength(2);
    expect(section.textContent).toContain("database is down");
  });

  it("is dirty while a value is typed and not saved", async () => {
    const limits = await mount();
    const input = host.querySelector<HTMLInputElement>("#limit-turns") as HTMLInputElement;
    expect(limits.dirty()).toBe(false);
    input.value = "9";
    expect(limits.dirty()).toBe(true);
    input.value = input.defaultValue;
    expect(limits.dirty()).toBe(false);
  });

  it.each([404, 503])("stays out where there are no limits (HTTP %d)", async (status) => {
    answers["/workspace-settings"] = new ApiError(status, "no");
    answers["/entitlements"] = new ApiError(404, "no");
    await mount();
    expect(section.hidden).toBe(true);
  });
});
