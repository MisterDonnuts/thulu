// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock("../api", async (original) => ({ ...(await original<typeof ApiModule>()), api: net }));
vi.mock("../auth", () => ({ sessionInfo: () => Promise.resolve({ role: "admin" }) }));

import type * as ApiModule from "../api";
import { ApiError } from "../api";
import { toggleFold } from "../ui/fold";
import {
  checkText,
  jevBody,
  jevRowHTML,
  jevState,
  mountJevSettings,
  type JevSettings,
} from "./jev";

const set: JevSettings = {
  configured: true,
  key_hint: "…7890",
  base_url: "https://api.typesafe.ai",
  daily_limit: 2000,
  images: "off",
  used_today: 12,
  updated_by: "Ana",
  updated_at: null,
};

describe("jevBody", () => {
  it("sends only what changed, and the key only when typed", () => {
    expect(
      jevBody(set, { key: "  ", base_url: set.base_url, daily_limit: "2000", images: "off" }),
    ).toEqual({});
    expect(
      jevBody(set, {
        key: " ts-new ",
        base_url: "https://jev.example",
        daily_limit: "50.7",
        images: "doubt",
      }),
    ).toEqual({
      key: "ts-new",
      base_url: "https://jev.example",
      daily_limit: 50,
      images: "doubt",
    });
  });
});

describe("jevRowHTML", () => {
  it("shows the hint and usage, and no key field until it is replaced", () => {
    const html = jevRowHTML(set, true);
    expect(html).toContain("…7890");
    expect(html).toContain("12 of 2,000 calls today");
    expect(html).toContain('data-jev="check"');
    expect(html).toMatch(/<option value="off" selected/);
    expect(html).not.toContain('id="jev-key"');
  });

  it("is read-only for a developer", () => {
    const html = jevRowHTML({ ...set, configured: false }, false);
    expect(html).toContain("Only an admin");
    expect(html).not.toContain("data-jev=");
    expect(html).toMatch(/id="jev-key"[^>]*disabled/);
  });

  it("warns once the day's calls are used up", () => {
    expect(jevState(set).dot).toBe("ok");
    expect(jevState({ ...set, used_today: 2000 }).tone).toBe("warn");
    expect(jevState({ ...set, configured: false, used_today: 2000 }).tone).toBe("muted");
  });
});

describe("checkText", () => {
  it("says how long Jev took or why it failed", () => {
    expect(checkText({ ok: true, status: 200, ms: 640 })).toBe("Jev answered in 640 ms.");
    expect(checkText({ ok: false, status: 502 })).toBe("Jev answered 502.");
    expect(checkText({ ok: false, status: 0, message: "unreachable" })).toBe("unreachable");
  });
});

describe("the Jev section", () => {
  let section: HTMLElement;
  let host: HTMLElement;

  const mount = async () => {
    const jev = mountJevSettings(section, host, { toast: () => undefined });
    await jev.refresh();
    const fold = host.querySelector<HTMLElement>("[data-fold]");
    if (fold) toggleFold(fold, true);
    return jev;
  };
  const input = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`);
  const button = (sel: string) => host.querySelector<HTMLButtonElement>(sel);
  const type = (id: string, value: string) => {
    const el = input(id);
    if (!el) throw new Error(`no #${id}`);
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  beforeEach(() => {
    net.get.mockReset().mockResolvedValue(set);
    net.put.mockReset();
    document.body.innerHTML = "<section hidden><h2>Tests</h2><div></div></section>";
    section = document.querySelector("section") as HTMLElement;
    host = section.querySelector("div") as HTMLElement;
  });

  it("replaces the key without touching the other fields", async () => {
    await mount();
    type("jev-limit", "500");
    button('[data-jev="replace"]')?.click();
    expect(document.activeElement).toBe(input("jev-key"));
    expect(input("jev-limit")?.value).toBe("500");
    expect(button("[data-save]")?.disabled).toBe(false);
  });

  it("is dirty from the first change until it is saved", async () => {
    net.put.mockResolvedValue({ ...set, daily_limit: 500 });
    const jev = await mount();
    expect(jev.dirty()).toBe(false);
    type("jev-limit", "500");
    expect(jev.dirty()).toBe(true);
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(jev.dirty()).toBe(false));
  });

  it("goes back to the stored key, and keeps Save only for what else changed", async () => {
    await mount();
    button('[data-jev="replace"]')?.click();
    type("jev-key", "ts-new");
    button('[data-jev="keep"]')?.click();
    expect(input("jev-key")).toBeNull();
    expect(host.textContent).toContain("…7890");
    expect(document.activeElement).toBe(button('[data-jev="replace"]'));
    expect(button("[data-save]")?.disabled).toBe(true);

    type("jev-limit", "500");
    button('[data-jev="replace"]')?.click();
    button('[data-jev="keep"]')?.click();
    expect(input("jev-limit")?.value).toBe("500");
    expect(button("[data-save]")?.disabled).toBe(false);
  });

  it("offers no way back where there is no stored key", async () => {
    net.get.mockResolvedValue({ ...set, configured: false });
    await mount();
    expect(input("jev-key")).not.toBeNull();
    expect(button('[data-jev="keep"]')).toBeNull();
  });

  it("says that the read failed and tries again", async () => {
    net.get.mockRejectedValueOnce(new ApiError(500, "database is down"));
    await mount();
    expect(section.hidden).toBe(false);
    expect(host.textContent).toContain("database is down");
    button("[data-load-retry]")?.click();
    await vi.waitFor(() => expect(host.textContent).toContain("…7890"));
    expect(section.textContent).not.toContain("database is down");
  });

  it("keeps what it had read, and what was typed meanwhile, when a later read fails", async () => {
    const jev = await mount();
    net.get.mockRejectedValueOnce(new ApiError(500, "database is down"));
    await jev.refresh();
    expect(section.textContent).toContain("database is down");
    type("jev-limit", "500");
    section.querySelector<HTMLButtonElement>("[data-load-retry]")?.click();
    await vi.waitFor(() => expect(section.textContent).not.toContain("database is down"));
    expect(input("jev-limit")?.value).toBe("500");
  });

  it.each([403, 404, 503])("stays out where it is not offered (HTTP %d)", async (status) => {
    net.get.mockRejectedValue(new ApiError(status, "no"));
    await mount();
    expect(section.hidden).toBe(true);
  });
});
