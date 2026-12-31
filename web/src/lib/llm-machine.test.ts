import { describe, expect, it } from "vitest";

import { engineStateText, machineChoices, machineTrouble } from "./llm-machine";
import type { LLMProfile } from "./llm-profiles";
import type { EngineState, Runner } from "./runners";

const NOW = Date.parse("2026-11-16T12:00:00Z");

function rn(over: Partial<Runner> = {}): Runner {
  return { id: "r1", name: "mac", created_at: "2026-11-01T00:00:00Z", online: true, ...over };
}

function state(over: Partial<EngineState> = {}): EngineState {
  return { engine: "claude-code", installed: true, logged_in: true, ...over };
}

const CC = { engineLabel: "Claude Code", loginCommand: "claude auth login" };

function machineProfile(over: Partial<LLMProfile> = {}): LLMProfile {
  return {
    id: "lp_1",
    name: "on-mac",
    engine: "claude-code",
    runner_id: "r1",
    runner_name: "mac",
    engine_state: state({ email: "ana@example.com" }),
    ...over,
  };
}

describe("engineStateText", () => {
  it.each([
    [state({ installed: false, logged_in: false }), "Claude Code not installed"],
    [state({ logged_in: false }), "Claude Code not signed in"],
    [state({ email: "ana@example.com", org: "Acme" }), "signed in"],
    [state(), "signed in"],
  ])("%o says %s", (st, want) => {
    expect(engineStateText(st, "Claude Code")).toBe(want);
  });
});

describe("machineChoices", () => {
  const runners = [
    rn(),
    rn({ id: "r2", name: "linux", online: false }),
    rn({ id: "r3", name: "old", revoked_at: "2026-11-10T00:00:00Z" }),
  ];

  it("lists live machines with their connection and the login a profile already saw", () => {
    const got = machineChoices(
      runners,
      "claude-code",
      "Claude Code",
      [machineProfile()],
      null,
      NOW,
    );
    expect(got.map((c) => c.id)).toEqual(["r1", "r2"]);
    expect(got[0]?.label).toContain("mac");
    expect(got[0]?.label).toContain("signed in");
    expect(got[0]?.label).not.toContain("@");
    expect(got[1]?.label).not.toContain("signed in");
  });

  it("ignores the login another engine reported on the same machine", () => {
    const codex = machineProfile({ engine: "codex" });
    const got = machineChoices(runners, "claude-code", "Claude Code", [codex], null, NOW);
    expect(got[0]?.label).not.toContain("signed in");
  });

  it("keeps the edited profile's machine even when revoked or not listed", () => {
    const onOld = machineProfile({ runner_id: "r3", runner_name: "old" });
    expect(
      machineChoices(runners, "claude-code", "Claude Code", [], onOld, NOW).map((c) => c.id),
    ).toEqual(["r1", "r2", "r3"]);
    const gone = machineProfile({ runner_id: "r9", runner_name: "gone" });
    expect(machineChoices(null, "claude-code", "Claude Code", [], gone, NOW)).toEqual([
      { id: "r9", label: "gone" },
    ]);
  });

  it("is empty when no machine is registered", () => {
    expect(machineChoices([], "claude-code", "Claude Code", [], null, NOW)).toEqual([]);
    expect(machineChoices(null, "claude-code", "Claude Code", [], null, NOW)).toEqual([]);
  });
});

describe("machineTrouble", () => {
  const trouble = (over: Partial<LLMProfile>, runner?: Runner, ctx = {}) =>
    machineTrouble(machineProfile(over), { ...CC, runner, ...ctx });

  it("has nothing to say about a machine that is ready, nor when its runner is not listed", () => {
    expect(trouble({}, rn())).toBeNull();
    expect(trouble({})).toBeNull();
  });

  it("proposes the login command the engine declares, or none", () => {
    const out = { engine_state: state({ logged_in: false }) };
    expect(trouble(out, rn())).toMatchObject({ state: "Not signed in", tone: "danger" });
    expect(trouble(out, rn())?.html).toContain(
      '<code class="code-inline">claude auth login</code>',
    );
    const silent = trouble(out, rn(), { engineLabel: "Codex", loginCommand: undefined });
    expect(silent?.html).not.toContain("<code");
    expect(silent?.html).toContain("Codex is not signed in on mac");
  });

  it("escapes the machine name and what the CLI printed", () => {
    const missing = trouble(
      { engine_state: state({ installed: false, logged_in: false, error: "<i>127</i>" }) },
      rn({ name: "<b>mac</b>" }),
    );
    expect(missing).toMatchObject({ state: "CLI missing", tone: "danger" });
    expect(missing?.html).toContain("&lt;b&gt;mac&lt;/b&gt;");
    expect(missing?.html).toContain("&lt;i&gt;127&lt;/i&gt;");
  });

  it("does not call an unreported CLI missing, and asks to start a current runner", () => {
    for (const runner of [
      rn({ protocol: 2, last_seen_at: "2026-11-16T11:59:00Z" }),
      rn(),
      undefined,
    ]) {
      const got = trouble({ engine_state: undefined }, runner);
      expect(got).toMatchObject({ state: "Not reported yet", tone: "warn" });
      expect(got?.html).toContain("thulu runner run");
    }
  });

  it("asks to update a runner too old to report its engines", () => {
    const old = rn({ protocol: 1, last_seen_at: "2026-11-16T11:59:00Z" });
    expect(trouble({ engine_state: undefined }, old)?.html).toContain("Update the runner");
  });

  it("says machines are off instead of blaming the runner", () => {
    expect(trouble({ engine_state: undefined }, undefined, { runnersOff: true })).toMatchObject({
      state: "Machines off",
      tone: "danger",
    });
  });

  it("puts an offline machine first and adds the login problem", () => {
    const offline = trouble({}, rn({ online: false }));
    expect(offline).toMatchObject({ state: "Machine offline", tone: "danger" });
    const both = trouble({ engine_state: state({ logged_in: false }) }, rn({ online: false }));
    expect(both?.html).toContain("not connected");
    expect(both?.html).toContain("claude auth login");
  });

  it("puts a revoked machine ahead of everything else", () => {
    const got = trouble(
      { engine_state: state({ logged_in: false }) },
      rn({ revoked_at: "2026-11-10T00:00:00Z", online: false }),
    );
    expect(got?.state).toBe("Machine revoked");
    expect(got?.html).not.toContain("claude auth login");
  });
});
