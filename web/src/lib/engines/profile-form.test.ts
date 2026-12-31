import { describe, expect, it } from "vitest";
import type { EngineInfo, LLMProfile } from "../llm-profiles";
import {
  OTHER_MODEL,
  PROFILE_FIELDS,
  commonPrefix,
  connectWays,
  editableWays,
  profileBody,
  profileFieldId,
  profileFormHTML,
  profileProblem,
  shownFields,
  suggestedName,
  type ProfileFormContext,
  type ProfileValues,
} from "./profile-form";

const claude: EngineInfo = {
  name: "claude-code",
  label: "Claude Code",
  provider: "anthropic",
  providers: ["anthropic", "bedrock", "vertex"],
  key_kinds: [
    { id: "api", label: "API key", prefix: "sk-ant-api" },
    { id: "oauth", label: "OAuth", prefix: "sk-ant-oat" },
    { id: "federation", label: "Federation", prefix: "", federated: true },
  ],
  models: ["sonnet", "opus"],
  effort: true,
  base_url: true,
  auth_header: true,
  machine_login: true,
};
const codex: EngineInfo = {
  name: "codex",
  label: "OpenAI Codex",
  provider: "openai",
  providers: ["openai"],
  key_kinds: [{ id: "api", label: "API key", prefix: "sk-" }],
  base_url: true,
  org_id: true,
};
const opencode: EngineInfo = {
  name: "opencode",
  label: "OpenCode",
  provider: "openai-compatible",
  providers: ["openai-compatible", "anthropic", "openai"],
  key_kinds: [{ id: "api", label: "API key", prefix: "" }],
  base_url: true,
};

const blank = Object.fromEntries(PROFILE_FIELDS.map((f) => [f, ""]));
const val = (over: Partial<ProfileValues> = {}): ProfileValues => ({
  ...(blank as unknown as ProfileValues),
  way: "key",
  name: "main",
  clearKey: false,
  isDefault: true,
  ...over,
});

const stored = (over: Partial<LLMProfile> = {}): LLMProfile => ({
  id: "p1",
  name: "main",
  engine: "claude-code",
  provider: "anthropic",
  has_key: true,
  is_default: true,
  ...over,
});

const ORG = "11111111-2222-3333-4444-555555555555";
const fed = { way: "federation", fedRule: "fdrl_1", fedAccount: "svac_1", fedOrg: ORG } as const;

describe("ways to connect", () => {
  it("offers what the engine and this install support", () => {
    expect(connectWays(claude, [])).toEqual(["key", "machine", "cloud", "federation"]);
    expect(connectWays(claude, null)).toEqual(["key", "cloud", "federation"]);
    expect(connectWays(codex, [])).toEqual(["key"]);
  });

  it("never moves a profile between a machine and a key", () => {
    expect(editableWays(claude, stored({ runner_id: "r1" }))).toEqual(["machine"]);
    expect(editableWays(claude, stored())).not.toContain("machine");
  });
});

describe("shownFields", () => {
  it("keeps each way to its own fields", () => {
    const key = shownFields(claude, val(), null);
    expect(key.has("key") && key.has("baseURL")).toBe(true);
    expect(key.has("authHeader") || key.has("provider") || key.has("orgID")).toBe(false);
    expect(shownFields(claude, val({ baseURL: "https://x" }), null).has("authHeader")).toBe(true);
    const machine = shownFields(claude, val({ way: "machine" }), null);
    expect(machine.has("runner")).toBe(true);
    expect(machine.has("key") || machine.has("baseURL")).toBe(false);
  });

  it("splits the two clouds and offers to drop only a stored credential", () => {
    const aws = shownFields(claude, val({ way: "cloud", cloud: "bedrock" }), null);
    expect(aws.has("awsKeyID") && aws.has("bedrockKey")).toBe(true);
    expect(aws.has("project") || aws.has("clearKey")).toBe(false);
    const gcp = shownFields(claude, val({ way: "cloud", cloud: "vertex" }), null);
    expect(gcp.has("project") && gcp.has("gcpSA")).toBe(true);
    expect(gcp.has("awsKeyID")).toBe(false);
    const kept = stored({ provider: "bedrock" });
    expect(shownFields(claude, val({ way: "cloud", cloud: "bedrock" }), kept).has("clearKey")).toBe(
      true,
    );
  });

  it("keeps the organization of Codex and the providers of OpenCode", () => {
    expect(shownFields(codex, val(), null).has("orgID")).toBe(true);
    expect(shownFields(opencode, val(), null).has("provider")).toBe(true);
  });
});

describe("profileProblem", () => {
  const field = (e: EngineInfo, v: Partial<ProfileValues>, p: LLMProfile | null = null) =>
    profileProblem(e, val(v), p)?.field;

  it("asks for a name and for a key, except when the stored one stays", () => {
    expect(field(claude, { name: "" })).toBe("name");
    expect(field(claude, {})).toBe("key");
    expect(field(claude, {}, stored())).toBeUndefined();
  });

  it("asks for a key again when the profile moves to another provider or way", () => {
    expect(field(claude, {}, stored({ provider: "bedrock" }))).toBe("key");
    const other = stored({ engine: "opencode", provider: "openai" });
    expect(field(opencode, { provider: "anthropic" }, other)).toBe("key");
    expect(field(opencode, { provider: "openai" }, other)).toBeUndefined();
  });

  it("catches a pasted password, not a gateway's own key", () => {
    expect(commonPrefix(claude)).toBe("sk-ant-");
    expect(profileProblem(claude, val({ key: "hunter2" }), null)?.text).toBe(
      "Claude Code keys start with sk-ant-",
    );
    expect(field(claude, { key: "sk-ant-oat-1" })).toBeUndefined();
    expect(field(claude, { key: "gw-1", baseURL: "https://x" })).toBeUndefined();
    expect(field(opencode, { key: "anything", provider: "openai" })).toBeUndefined();
  });

  it("asks for the address only where the provider has none", () => {
    expect(field(opencode, { key: "k", provider: "openai-compatible" })).toBe("baseURL");
    expect(field(opencode, { key: "k", provider: "openai" })).toBeUndefined();
  });

  it("checks what each cloud needs", () => {
    const cloud = { way: "cloud", cloud: "bedrock" } as const;
    expect(field(claude, cloud)).toBe("region");
    expect(field(claude, { ...cloud, region: "us-east-1" })).toBeUndefined();
    expect(field(claude, { ...cloud, region: "us-east-1", awsKeyID: "A" })).toBe("awsSecret");
    expect(field(claude, { ...cloud, cloud: "vertex", region: "us-east5" })).toBe("project");
  });

  it("names the federation ID that is off", () => {
    expect(field(claude, fed)).toBeUndefined();
    expect(field(claude, { ...fed, fedRule: "svac_1" })).toBe("fedRule");
    expect(field(claude, { ...fed, fedAccount: "x" })).toBe("fedAccount");
    expect(field(claude, { ...fed, fedOrg: "x" })).toBe("fedOrg");
    expect(field(claude, { ...fed, fedWorkspace: "x" })).toBe("fedWorkspace");
  });

  it("asks for the ID when the model is another one", () => {
    const other = { key: "sk-ant-api-1", model: OTHER_MODEL };
    expect(field(claude, other)).toBe("otherModel");
    expect(field(claude, { ...other, way: "machine", runner: "r1" })).toBe("otherModel");
    expect(field(claude, { ...other, otherModel: "claude-x" })).toBeUndefined();
  });

  it("asks which machine", () => {
    expect(field(claude, { way: "machine" })).toBe("runner");
  });
});

describe("profileBody", () => {
  it("sends the kind that matches the pasted key", () => {
    expect(profileBody(claude, val({ key: "sk-ant-oat-1" }), null)).toMatchObject({
      engine: "claude-code",
      provider: "anthropic",
      key: "sk-ant-oat-1",
      kind: "oauth",
      is_default: true,
    });
    const gateway = val({ key: "gw", baseURL: "https://x", authHeader: "bearer" });
    expect(profileBody(claude, gateway, null)).toMatchObject({
      kind: "api",
      auth_header: "bearer",
    });
  });

  it("leaves an empty secret out, so the stored one stays", () => {
    const body = profileBody(claude, val(), stored());
    for (const k of ["key", "kind", "engine", "is_default", "clear_key"])
      expect(body, k).not.toHaveProperty(k);
  });

  it("drops what was typed for another way", () => {
    const body = profileBody(
      claude,
      val({ ...fed, key: "sk-ant-api-1", baseURL: "https://x", region: "us-east-1" }),
      null,
    );
    expect(body).not.toHaveProperty("key");
    expect(body).toMatchObject({ base_url: "", region: "", kind: "federation" });
    expect(body.federation).toMatchObject({ federation_rule_id: "fdrl_1", organization_id: ORG });
  });

  it("sends a machine profile no provider or credential fields", () => {
    const body = profileBody(claude, val({ way: "machine", runner: "r1", key: "x" }), null);
    expect(body).toMatchObject({ runner_id: "r1" });
    expect(body).not.toHaveProperty("provider");
    expect(body).not.toHaveProperty("key");
  });

  it("sends cloud credentials without a kind, and the wish to drop them", () => {
    const v = val({
      way: "cloud",
      cloud: "bedrock",
      region: "us-east-1",
      bedrockKey: "b",
      clearKey: true,
    });
    const body = profileBody(claude, v, stored({ provider: "bedrock" }));
    expect(body).toMatchObject({ provider: "bedrock", key: "b", clear_key: true });
    expect(body).not.toHaveProperty("kind");
  });

  it("reads the model from the list or from the box", () => {
    expect(profileBody(claude, val({ model: "opus" }), null).model).toBe("opus");
    const own = val({ model: OTHER_MODEL, otherModel: "claude-x" });
    expect(profileBody(claude, own, null).model).toBe("claude-x");
  });
});

describe("profileFormHTML", () => {
  const ctx = (over: Partial<ProfileFormContext> = {}): ProfileFormContext => ({
    engine: claude,
    editing: null,
    first: true,
    hasDefault: false,
    name: "default-claude-code",
    ways: connectWays(claude, []),
    machines: [],
    ...over,
  });

  it("writes each field once, with or without a profile to edit", () => {
    for (const c of [ctx(), ctx({ first: false }), ctx({ editing: stored(), first: false })]) {
      const html = profileFormHTML(c);
      for (const f of PROFILE_FIELDS)
        expect(html.split(`id="${profileFieldId(f)}"`).length, f).toBeLessThanOrEqual(2);
    }
  });

  it("keeps the model of a profile that the engine does not list", () => {
    const html = profileFormHTML(ctx({ editing: stored({ model: "claude-x" }), first: false }));
    expect(html).toContain('<option value="claude-x" selected>');
  });

  it("ticks the default box only for a new profile of an engine without one", () => {
    const ticked = (over: Partial<ProfileFormContext>) =>
      /<input[^>]*id="prof-default"[^>]*>/
        .exec(profileFormHTML(ctx({ first: false, ...over })))?.[0]
        .includes(" checked");
    expect(ticked({})).toBe(true);
    expect(ticked({ hasDefault: true })).toBe(false);
    expect(ticked({ editing: stored({ is_default: false }) })).toBe(false);
  });

  it("never writes a stored secret, and escapes the rest", () => {
    const editing = stored({ name: '"><img src=x>', key_hint: "…x7Qa" });
    const html = profileFormHTML(ctx({ editing, name: editing.name, first: false }));
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/id="prof-key"[^>]*value=/);
  });
});

describe("suggestedName", () => {
  it("leaves the box empty when the name is taken", () => {
    expect(suggestedName(claude, [])).toBe("default-claude-code");
    expect(suggestedName(claude, [stored({ name: "default-claude-code" })])).toBe("");
  });
});
