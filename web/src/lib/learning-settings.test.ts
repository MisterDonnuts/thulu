// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  profiles: null as unknown[] | null,
  put: [] as unknown[],
}));

vi.mock("./auth", () => ({ sessionInfo: () => Promise.resolve({ role: "admin" }) }));
vi.mock("./api", () => ({
  ApiError: class extends Error {},
  api: {
    get: (path: string) => {
      if (path === "/learning/settings")
        return Promise.resolve({
          settings: {
            enabled: true,
            marks_enabled: true,
            auto_apply: false,
            trigger_score: 5,
            monthly_budget_usd: 10,
            max_marks_per_run: 3,
            curator_profile: "lp-9",
            curator_model: "",
          },
          month_cost_usd: 0,
          auto_apply_ready: false,
        });
      if (path === "/llm-profiles")
        return db.profiles
          ? Promise.resolve({ profiles: db.profiles })
          : Promise.reject(new Error("profiles did not answer"));
      return Promise.reject(new Error("no stats"));
    },
    put: (_path: string, body: unknown) => {
      db.put.push(body);
      return Promise.resolve({});
    },
  },
}));

import { mountLearningSettings } from "./learning-settings";

let host: HTMLElement;
const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const retry = () => host.querySelector<HTMLButtonElement>("[data-load-retry]");

beforeEach(async () => {
  db.profiles = null;
  db.put = [];
  host = document.createElement("div");
  document.body.replaceChildren(host);
  await mountLearningSettings(host, { toast: () => undefined }).refresh();
});

describe("learning settings when the profiles do not load", () => {
  it("keeps the curator's key when something else is saved", async () => {
    expect(field<HTMLSelectElement>("lrn-profile").value).toBe("lp-9");
    field<HTMLInputElement>("lrn-trigger").value = "8";
    host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true }));
    await vi.waitFor(() => expect(db.put).toHaveLength(1));
    expect(db.put[0]).toEqual({ trigger_score: 8 });
  });

  it("says so, and Try again lists them without losing what was typed", async () => {
    expect(host.textContent).toContain("profiles did not answer");
    field<HTMLInputElement>("lrn-trigger").value = "8";
    db.profiles = [{ id: "lp-9", name: "Curator key" }];
    retry()?.click();
    await vi.waitFor(() => expect(retry()).toBeNull());
    expect(field<HTMLSelectElement>("lrn-profile").selectedOptions[0].textContent).toBe(
      "Curator key",
    );
    expect(field<HTMLInputElement>("lrn-trigger").value).toBe("8");
  });
});
