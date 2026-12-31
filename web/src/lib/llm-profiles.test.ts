import { describe, expect, it } from "vitest";

import type { AgentLite, EngineInfo, KeyReason, LLMProfile } from "./llm-profiles";
import {
  agentsOnDefault,
  canRecheck,
  effortLabel,
  isCloudProvider,
  keyNoteText,
  keyNoteTone,
  keyRejected,
  keyTrouble,
  profileModelText,
  providerLabel,
  refusedText,
} from "./llm-profiles";

const engines: EngineInfo[] = [
  { name: "claude", label: "Claude", provider: "anthropic", is_default: true },
  { name: "codex", label: "Codex", provider: "openai" },
];

function profile(p: Partial<LLMProfile>): LLMProfile {
  return { id: "p1", name: "p1", engine: "claude", ...p };
}

describe("agentsOnDefault", () => {
  const agents: AgentLite[] = [
    { name: "dev", engine: "claude" },
    { name: "review", engine: "codex" },
    { name: "plan" },
  ];

  it("counts the agents that named no engine against the fallback one", () => {
    expect(agentsOnDefault("claude", [], agents, engines)).toEqual(["dev", "plan"]);
    expect(agentsOnDefault("codex", [], agents, engines)).toEqual(["review"]);
  });

  it("drops agents bound to a profile of their own, whichever profile it is", () => {
    const bound = [profile({ id: "x", engine: "codex", bound_agents: ["dev"] })];
    expect(agentsOnDefault("claude", bound, agents, engines)).toEqual(["plan"]);
  });

  it("puts nobody on the fallback when no engine claims to be one", () => {
    const orphans = engines.map((e) => ({ ...e, is_default: false }));
    expect(agentsOnDefault("claude", [], agents, orphans)).toEqual(["dev"]);
  });
});

describe("profileModelText", () => {
  it("prefers the profile's model, then the engine's fallback, then the CLI's", () => {
    expect(profileModelText("opus", "sonnet")).toBe("opus");
    expect(profileModelText("", "sonnet")).toBe("sonnet (engine default)");
    expect(profileModelText(undefined, undefined)).toBe("CLI default model");
  });
});

describe("providers", () => {
  it("treats only bedrock and vertex as clouds", () => {
    expect(isCloudProvider("bedrock")).toBe(true);
    expect(isCloudProvider("vertex")).toBe(true);
    expect(isCloudProvider("anthropic")).toBe(false);
    expect(isCloudProvider(undefined)).toBe(false);
  });

  it("labels the known providers and passes others through", () => {
    expect(providerLabel("bedrock")).toBe("Amazon Bedrock");
    expect(providerLabel("openai-compatible")).toBe(
      "OpenAI-compatible API (DeepSeek, OpenRouter, vLLM)",
    );
    expect(providerLabel("mystery")).toBe("mystery");
  });
});

describe("effortLabel", () => {
  it("words the stored level and keeps an unknown one", () => {
    expect(effortLabel("high")).toBe("high");
    expect(effortLabel("max")).toBe("max");
  });
});

describe("keyNoteText", () => {
  it("words each reason from the facts the daemon stored", () => {
    expect(
      keyNoteText(
        profile({
          key_state: "unreachable",
          key_reason: "no_answer",
          key_host: "api.anthropic.com",
        }),
      ),
    ).toBe("api.anthropic.com did not answer. Check the key again later.");
    expect(keyNoteText(profile({ key_state: "unreachable", key_reason: "no_answer" }))).toBe(
      "The provider did not answer. Check the key again later.",
    );
    expect(
      keyNoteText(profile({ key_state: "unreachable", key_reason: "unexpected", key_status: 503 })),
    ).toBe("The provider answered HTTP 503, so the key could not be confirmed.");
    expect(keyNoteText(profile({ key_state: "unchecked", key_reason: "not_checkable" }))).toMatch(
      /^Not checked: /,
    );
  });
  it("says nothing for a valid key or a reason it does not know", () => {
    expect(keyNoteText(profile({ key_state: "valid" }))).toBe("");
    expect(
      keyNoteText(profile({ key_state: "unchecked", key_reason: "later" as unknown as KeyReason })),
    ).toBe("");
  });
});

describe("refusedText", () => {
  it("is empty without a refusal and ignores Go's zero time", () => {
    expect(refusedText(profile({}))).toBe("");
    expect(refusedText(profile({ refused_status: 403, refused_at: "0001-01-01T00:00:00Z" }))).toBe(
      "The provider refused a run's call with this key (HTTP 403).",
    );
  });
  it("says when it happened", () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(refusedText(profile({ refused_status: 401, refused_at: at }))).toMatch(
      /^The provider refused a run's call with this key \(HTTP 401\) .+ ago\.$/,
    );
  });
});

describe("canRecheck", () => {
  it("offers a re-check only for a key the check can answer", () => {
    expect(canRecheck(profile({ has_key: true, key_state: "unreachable" }))).toBe(true);
    expect(canRecheck(profile({ has_key: false }))).toBe(false);
    expect(
      canRecheck(profile({ has_key: true, key_state: "unchecked", key_reason: "not_checkable" })),
    ).toBe(false);
  });
});

describe("keyTrouble", () => {
  it("says nothing for a good key, an unchecked one, or no profile", () => {
    expect(keyTrouble(undefined)).toBeNull();
    expect(keyTrouble(profile({ key_state: "valid" }))).toBeNull();
    expect(keyTrouble(profile({ key_state: "unchecked", key_reason: "not_checkable" }))).toBeNull();
  });
  it("tells a refused key from a provider that did not answer", () => {
    const down = profile({ key_state: "unreachable", key_reason: "no_answer", key_host: "api.x" });
    expect(keyTrouble(down)).toEqual({ tone: "warn", text: keyNoteText(down) });
    expect(keyNoteTone(down)).toBe("warn");
    expect(keyRejected(down)).toBe(false);
    const bad = profile({ key_state: "invalid", key_reason: "rejected", key_status: 401 });
    expect(keyTrouble(bad)?.tone).toBe("danger");
    expect(keyRejected(bad)).toBe(true);
    const refused = profile({ key_state: "unreachable", refused_status: 403 });
    expect(keyTrouble(refused)).toEqual({ tone: "danger", text: refusedText(refused) });
  });
});
