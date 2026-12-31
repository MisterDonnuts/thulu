// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ api: {} }));

import { mountTester, normalizeTester, testerHTML, type AgentTester } from "./agent-tester";

describe("the tester settings", () => {
  it("reads as unchanged what the daemon sent", () => {
    const sent = { on: true, executor: { kind: "same" } };
    expect(normalizeTester(sent)).toEqual(sent);
    expect(normalizeTester(undefined)).toEqual({ on: false, executor: { kind: "same" } });
  });

  it("lists what is missing only when it is a tester", () => {
    const needs = { chat: false, prompt: false };
    expect(testerHTML(normalizeTester(null), needs, null)).not.toContain("tester-needs");
    const html = testerHTML({ on: true, executor: { kind: "same" } }, needs, null);
    expect(html.match(/data-tone="warn"/g)).toHaveLength(2);
    expect(html).toContain("data-open-prompts");
  });

  it("keeps a tester-kind agent a tester, with its executor in view", () => {
    const html = testerHTML(normalizeTester(null), { chat: true, prompt: true, kind: true }, null);
    expect(html).toMatch(/id="tester-on"[^>]*checked/);
    expect(html).toMatch(/id="tester-on"[^>]*disabled/);
    expect(html).toContain("panel-sm");
  });

  it("changes with the check and with the executor", () => {
    const root = document.createElement("div");
    document.body.append(root);
    let value: AgentTester = normalizeTester(null);
    mountTester(
      root,
      {
        value: () => value,
        needs: () => ({ chat: true, prompt: true }),
        choices: () => ({
          credentials: [],
          decision: [{ provider: "jev", label: "Jev", ready: true }],
        }),
        change: (v) => (value = v),
        openPrompts: () => undefined,
      },
      new AbortController().signal,
    );
    root.querySelector<HTMLInputElement>("#tester-on")?.click();
    expect(value.on).toBe(true);
    root.querySelector<HTMLElement>('[data-exec="decision:jev"]')?.click();
    expect(value.executor).toEqual({ kind: "decision", provider: "jev" });
    root.querySelector<HTMLElement>('[data-exec="same"]')?.click();
    expect(value.executor).toEqual({ kind: "same" });
  });
});
