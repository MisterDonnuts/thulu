import { describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ api: {} }));

import type { RecordingAgent } from "../evidence-view";
import {
  cleanExecutor,
  credentialOf,
  executorName,
  executorProblem,
  firstCrew,
  modelOf,
  parseCrewPref,
  rememberCrew,
  suggestedModel,
  type Credential,
  type ExecutorChoices,
} from "./crew";

const cred = (o: Partial<Credential>): Credential => ({
  engine: "claude-code",
  engine_label: "Claude Code",
  profile: "",
  name: "",
  kind: "subscription",
  own: false,
  default: false,
  ready: true,
  models: [],
  suggested_model: "sonnet",
  lists_models: false,
  ...o,
});

const choices: ExecutorChoices = {
  credentials: [
    cred({ engine: "codex", profile: "c1", ready: false, reason: "Runs on another machine." }),
    cred({ own: true, profile: "mine" }),
    cred({ profile: "other" }),
  ],
  decision: [{ provider: "jev", label: "Jev", ready: true }],
};

const agent = (name: string, o: Partial<RecordingAgent> = {}): RecordingAgent => ({
  type: name.toLowerCase(),
  name,
  browser: true,
  ready: true,
  ...o,
});

describe("executors", () => {
  it("keeps only what each kind needs", () => {
    expect(cleanExecutor({ kind: "model", engine: "codex", model: "m", provider: "x" })).toEqual({
      kind: "model",
      engine: "codex",
      model: "m",
    });
    expect(cleanExecutor({ kind: "model", engine: "codex" })).toEqual({});
    expect(cleanExecutor({ kind: "decision" })).toEqual({ kind: "decision", provider: "jev" });
    expect(cleanExecutor("x")).toEqual({});
  });

  it("names no profile for the tester's own credential, and the profile for any other", () => {
    const [codex, own, other] = choices.credentials;
    expect(modelOf(own, "haiku")).toEqual({ kind: "model", engine: "claude-code", model: "haiku" });
    expect(modelOf(other, "haiku").profile).toBe("other");
    expect(credentialOf(choices, modelOf(own, "haiku"))).toBe(own);
    expect(credentialOf(choices, modelOf(codex, "gpt"))).toBe(codex);
    expect(suggestedModel(choices)).toEqual(modelOf(own, "sonnet"));
  });

  it("says why one cannot answer", () => {
    const codex = modelOf(choices.credentials[0], "gpt");
    expect(executorProblem(choices, codex)).toBe("Runs on another machine.");
    expect(executorProblem(choices, {})).toBe("");
    expect(executorProblem(choices, { kind: "decision", provider: "jev" })).toBe("");
    expect(executorProblem(choices, { kind: "model", engine: "gone", model: "m" })).toBe(
      "No longer available: pick another one.",
    );
    expect(executorProblem(null, codex)).toBe("");
    expect(executorName({ kind: "decision", provider: "jev" })).toBe("Jev");
  });
});

describe("the last crew", () => {
  it("goes one per project, newest first", () => {
    let pref = parseCrewPref({ recent: [{ project: "p1", agent: "A" }, { agent: "no project" }] });
    pref = rememberCrew(pref, "p2", { agent: "B", executor: {} });
    pref = rememberCrew(pref, "p1", { agent: "C", executor: {} });
    expect(pref.recent.map((c) => [c.project, c.agent])).toEqual([
      ["p1", "C"],
      ["p2", "B"],
    ]);
  });

  it("falls back to any project's, then to the daemon's pick with its own executor", () => {
    const jev = { kind: "decision" as const, provider: "jev" };
    const agents = [agent("A"), agent("B", { executor: jev }), agent("C", { ready: false })];
    const pref = { recent: [{ project: "p2", agent: "A", executor: jev }] };
    expect(firstCrew(agents, "b", pref, "p1")).toEqual({ agent: "A", executor: jev });
    const gone = { recent: [{ project: "p1", agent: "C", executor: {} }] };
    expect(firstCrew(agents, "b", gone, "p1")).toEqual({ agent: "B", executor: jev });
    expect(firstCrew([], "", gone, "p1")).toBeNull();
  });
});
