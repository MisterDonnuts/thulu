import { describe, expect, it } from "vitest";
import { connectedText, loginLineHTML, loginSteps, type EngineLogin } from "./logins";

const base: EngineLogin = { engine: "claude-code", connected: false, pending: false };

describe("the line about a person's own account", () => {
  const acts = (l: EngineLogin, canUse = true) =>
    [...loginLineHTML(l, canUse).matchAll(/data-eng="([^"]+)"/g)].map((m) => m[1]);

  it("offers what fits the state of the sign-in", () => {
    expect(acts(base)).toEqual(["login-connect"]);
    expect(acts({ ...base, connected: true })).toEqual(["login-disconnect"]);
    expect(acts({ ...base, pending: true, phase: "preparing" })).toEqual([
      "login-cancel",
      "login-resume",
    ]);
  });

  it("offers nothing to a role that cannot sign in", () => {
    expect(acts(base, false)).toEqual([]);
  });

  it("names the account its runs use, and the organization when there is one", () => {
    const own = { ...base, connected: true, email: "ada@example.com" };
    expect(loginLineHTML(own, true)).toContain("use your sign-in, ada@example.com<");
    expect(loginLineHTML({ ...own, org: "R&D" }, true)).toContain("ada@example.com · R&amp;D");
    expect(loginLineHTML({ ...base, connected: true }, true)).toContain("use your sign-in<");
  });

  it("says which account was just connected", () => {
    const own = { ...base, connected: true, email: "ada@example.com", org: "Acme" };
    expect(connectedText(own, "Claude Code")).toBe("Connected as ada@example.com · Acme");
    expect(connectedText(base, "Claude Code")).toBe("Your Claude Code account is connected");
  });
});

describe("engine login steps", () => {
  it("show the elapsed time while the CLI is prepared, with no link yet", () => {
    const steps = loginSteps("Claude Code", { phase: "preparing" }, 8, false);
    expect(steps.map((s) => s.state)).toEqual(["now", "pending", "pending"]);
    expect(steps[0].detail).toContain("8");
    expect(steps[0].note).toBeTruthy();
    expect(steps[1].action).toBeUndefined();
  });

  it("offer the link once it exists, then ask for the code after it was opened", () => {
    const flow = { phase: "waiting_code" as const, url: "https://claude.ai/oauth/authorize?x=1" };
    const before = loginSteps("Claude Code", flow, 12, false);
    expect(before.map((s) => s.state)).toEqual(["done", "now", "pending"]);
    expect(before[1].action?.href).toBe(flow.url);
    expect(before[1].action?.attrs?.target).toBe("_blank");
    const after = loginSteps("Claude Code", flow, 20, true);
    expect(after.map((s) => s.state)).toEqual(["done", "done", "now"]);
  });

  it("mark the preparation as blocked when it failed", () => {
    const steps = loginSteps("Claude Code", { phase: "failed", error: "no image" }, 3, false);
    expect(steps[0].state).toBe("blocked");
    expect(steps[1].action).toBeUndefined();
  });
});
