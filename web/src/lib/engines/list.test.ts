import { describe, expect, it } from "vitest";
import type { EngineInfo, LLMProfile } from "../llm-profiles";
import type { Runner } from "../runners";
import {
  engineFold,
  engineListHTML,
  engineMenusHTML,
  engineState,
  memberListHTML,
  profileTrouble,
  profileUsers,
  runsWith,
  type EnginesView,
} from "./list";

const claude: EngineInfo = {
  name: "claude-code",
  label: "Claude Code",
  provider: "anthropic",
  is_default: true,
  fallback_model: "sonnet",
};
const codex: EngineInfo = { name: "codex", label: "OpenAI Codex", provider: "openai" };

const mac: Runner = {
  id: "r1",
  name: "MacBook-Pro",
  created_at: "2026-11-01T00:00:00Z",
  online: true,
};

const prof = (over: Partial<LLMProfile> = {}): LLMProfile => ({
  id: "p1",
  name: "main",
  engine: "claude-code",
  has_key: true,
  key_hint: "…x7Qa",
  is_default: true,
  ...over,
});

const onMac = (over: Partial<LLMProfile> = {}) =>
  prof({
    has_key: false,
    key_hint: undefined,
    runner_id: "r1",
    engine_state: {
      engine: "claude-code",
      installed: true,
      logged_in: true,
      email: "ada@example.com",
    },
    ...over,
  });

const view = (over: Partial<EnginesView> = {}): EnginesView => ({
  engines: [claude, codex],
  profiles: [prof()],
  agents: [{ name: "dev" }, { name: "qa" }, { name: "docs", engine: "codex" }],
  runners: [mac],
  versions: null,
  versionsProblem: "",
  checking: false,
  logins: [],
  loginsProblem: "",
  canLogin: true,
  ...over,
});

describe("runsWith", () => {
  it("says the model, the effort and whose credential", () => {
    expect(runsWith(prof({ model: "opus", effort: "high" }), view())).toBe(
      "opus, high effort, key …x7Qa",
    );
    expect(runsWith(onMac(), view())).toBe("sonnet, the engine's own, account on MacBook-Pro");
    expect(runsWith(prof({ model: "m", provider: "bedrock", region: "us-east-1" }), view())).toBe(
      "m, Amazon Bedrock, us-east-1",
    );
  });

  it("keeps the personal email out of the screen", () => {
    const v = view({ profiles: [onMac()] });
    expect(engineListHTML(v) + engineMenusHTML(v)).not.toContain("@");
  });
});

describe("engineState", () => {
  it("is ready with a default that works", () => {
    expect(engineState(claude, view())).toMatchObject({ text: "Ready", dot: "ok" });
  });

  it("counts who cannot run without a default, unless the host's credential covers them", () => {
    expect(engineState(codex, view())).toMatchObject({ text: "1 agent can't run", tone: "danger" });
    expect(engineState({ ...codex, host_fallback: true }, view()).tone).toBe("neutral");
    expect(engineState(codex, view({ agents: [] })).text).toBe("Not set up");
  });

  it("does not call an engine unconfigured when it has a profile that is not the default", () => {
    const other = view({ agents: [], profiles: [prof({ is_default: false })] });
    expect(engineState(claude, other).text).toBe("No default profile");
  });

  it("raises no alarm in an install that has no profile yet", () => {
    expect(engineState(claude, view({ profiles: [] }))).toMatchObject({
      text: "Not set up",
      tone: "muted",
    });
  });

  it("puts the default's trouble ahead of the others'", () => {
    const bad = prof({ id: "p2", is_default: false, key_state: "invalid", key_status: 401 });
    expect(engineState(claude, view({ profiles: [prof(), bad] }))).toMatchObject({
      text: "1 profile with problems",
      tone: "warn",
    });
    const offline = view({ profiles: [onMac(), bad], runners: [{ ...mac, online: false }] });
    expect(engineState(claude, offline)).toMatchObject({
      text: "Machine offline",
      tone: "danger",
    });
  });

  it("says when an update is going in", () => {
    const versions = {
      engines: [
        {
          engine: "claude-code",
          label: "Claude Code",
          pinned: "2.0.0",
          current: "2.0.0",
          installing: "2.1.0",
          update_available: false,
          machines: [],
        },
      ],
      can_change: true,
      lookups_off: false,
    };
    expect(engineState(claude, view({ versions }))).toMatchObject({
      text: "Updating to 2.1.0",
      pulse: true,
    });
  });
});

describe("profileTrouble", () => {
  it("names who rejected the key, and the gateway when there is one", () => {
    const refused = prof({ refused_status: 401 });
    expect(profileTrouble(refused, view())?.html).toContain(
      "Anthropic rejected the key (HTTP 401)",
    );
    const gateway = prof({
      key_state: "invalid",
      key_status: 403,
      base_url: "https://llm.internal",
      key_host: "llm.internal",
    });
    expect(profileTrouble(gateway, view())?.html).toContain("llm.internal rejected the key");
  });

  it("does not ask for another key where the profile has none", () => {
    const fed = {
      federation_rule_id: "fdrl_1",
      organization_id: "o",
      service_account_id: "svac_1",
    };
    const federated = profileTrouble(
      prof({ has_key: false, federation: fed, refused_status: 401 }),
      view(),
    );
    expect(federated?.state).toBe("Credential rejected");
    expect(federated?.html).toContain("Anthropic rejected the credential (HTTP 401)");
    expect(federated?.html).toContain("federation rule");
    const cloud = profileTrouble(prof({ provider: "bedrock", refused_status: 403 }), view());
    expect(cloud?.html).toContain("Amazon Bedrock rejected the credential (HTTP 403)");
    expect(cloud?.html).toContain("cloud credentials");
    for (const p of [federated, cloud]) expect(p?.html).not.toContain("paste another");
  });

  it("only warns when nobody answered", () => {
    const p = prof({ key_state: "unreachable", key_reason: "no_answer" });
    expect(profileTrouble(p, view())?.tone).toBe("warn");
  });
});

describe("profileUsers", () => {
  it("adds the agents that follow the default to the ones bound to it", () => {
    const def = prof({ bound_agents: ["docs"] });
    expect(profileUsers(def, view({ profiles: [def] }))).toEqual(["docs", "dev", "qa"]);
    const extra = prof({ id: "p2", is_default: false });
    expect(profileUsers(extra, view({ profiles: [def, extra] }))).toEqual([]);
  });
});

describe("the row of an engine", () => {
  it("asks to set it up only while it has no default", () => {
    expect(engineFold(claude, view()).actionsHTML).toBeUndefined();
    expect(engineFold(claude, view({ profiles: [] })).actionsHTML).toContain("btn-primary");
    expect(engineFold(codex, view({ agents: [] })).actionsHTML).not.toContain("btn-primary");
  });

  it("marks the default only among several profiles", () => {
    expect(engineFold(claude, view()).bodyHTML).not.toContain("badge");
    const two = view({ profiles: [prof(), prof({ id: "p2", is_default: false })] });
    expect(engineFold(claude, two).bodyHTML).toContain("badge");
  });

  it("gives every menu button its menu, outside the list", () => {
    const v = view({ profiles: [prof(), prof({ id: "p2", is_default: false })] });
    const menus = engineMenusHTML(v);
    const ids = [...engineListHTML(v).matchAll(/data-menu="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(3);
    for (const id of ids) expect(menus).toContain(`id="${id}"`);
  });

  it("offers a key check only for a key, and the default only to the rest", () => {
    expect(engineMenusHTML(view())).toContain('data-eng="check"');
    expect(engineMenusHTML(view())).not.toContain('data-eng="make-default"');
    expect(engineMenusHTML(view({ profiles: [onMac({ is_default: false })] }))).not.toContain(
      'data-eng="check"',
    );
  });

  it("escapes names", () => {
    const v = view({ profiles: [prof({ name: "<img src=x>" })], agents: [{ name: "<i>a</i>" }] });
    expect(engineListHTML(v) + engineMenusHTML(v)).not.toMatch(/<img|<i>/);
  });
});

describe("memberListHTML", () => {
  it("shows a member their own sign-in and nothing about profiles", () => {
    const logins = [{ engine: "claude-code", connected: false, pending: false }];
    const html = memberListHTML({ logins, loginsProblem: "", canLogin: true }, () => "Claude Code");
    expect(html).toContain('data-eng="login-connect"');
    expect(html).toContain("Only an admin");
    expect(html).not.toContain('data-eng="add"');
  });
});
