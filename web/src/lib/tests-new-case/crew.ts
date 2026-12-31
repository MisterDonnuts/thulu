import { t } from "../../i18n";
import { api } from "../api";
import type { RecordingAgent } from "../evidence-view";
import { loadPreferences } from "../preferences";

export interface Executor {
  kind?: "" | "same" | "model" | "decision";
  engine?: string;
  profile?: string;
  model?: string;
  provider?: string;
}

export interface Credential {
  engine: string;
  engine_label: string;
  profile: string;
  name: string;
  kind: "subscription" | "api_key" | "machine" | "cloud" | "federation" | "host";
  own: boolean;
  default: boolean;
  ready: boolean;
  reason?: string;
  via?: string;
  models: string[];
  suggested_model: string;
  lists_models: boolean;
}

export interface DecisionModel {
  provider: string;
  label: string;
  ready: boolean;
  reason?: string;
}

export interface ExecutorChoices {
  credentials: Credential[];
  decision: DecisionModel[];
}

export interface Crew {
  agent: string;
  executor: Executor;
}

export const CREW_PREF = "tests.crew";
const CREW_CACHE = "octopus.tests.crew";
const CREW_MAX = 12;

export interface CrewPref {
  recent: Array<Crew & { project: string }>;
}

export const isSame = (e: Executor | undefined): boolean => !e?.kind || e.kind === "same";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function cleanExecutor(raw: unknown): Executor {
  const e = (raw ?? {}) as Record<string, unknown>;
  if (e.kind === "decision") return { kind: "decision", provider: str(e.provider) || "jev" };
  if (e.kind === "model" && str(e.engine) && str(e.model)) {
    const profile = str(e.profile);
    const out: Executor = { kind: "model", engine: str(e.engine), model: str(e.model) };
    return profile ? { ...out, profile } : out;
  }
  return {};
}

export function parseCrewPref(raw: unknown): CrewPref {
  const list = (raw as { recent?: unknown } | null)?.recent;
  if (!Array.isArray(list)) return { recent: [] };
  const recent = (list as Array<Record<string, unknown> | null>)
    .filter((c) => str(c?.project) && str(c?.agent))
    .map((c) => ({
      project: str(c?.project),
      agent: str(c?.agent),
      executor: cleanExecutor(c?.executor),
    }));
  return { recent: recent.slice(0, CREW_MAX) };
}

export function rememberCrew(pref: CrewPref, project: string, crew: Crew): CrewPref {
  const rest = pref.recent.filter((c) => c.project !== project);
  return { recent: [{ project, ...crew }, ...rest].slice(0, CREW_MAX) };
}

function cached(): CrewPref {
  try {
    return parseCrewPref(JSON.parse(localStorage.getItem(CREW_CACHE) ?? "null"));
  } catch {
    return { recent: [] };
  }
}

export async function loadCrewPref(): Promise<CrewPref> {
  try {
    const saved = (await loadPreferences())[CREW_PREF];
    return saved ? parseCrewPref(saved) : cached();
  } catch {
    return cached();
  }
}

function cacheCrew(pref: CrewPref): void {
  try {
    localStorage.setItem(CREW_CACHE, JSON.stringify(pref));
  } catch {
    return;
  }
}

export async function saveCrewPref(pref: CrewPref): Promise<void> {
  cacheCrew(pref);
  await api.put(`/me/preferences/${CREW_PREF}`, pref).catch(() => undefined);
}

export const agentUsable = (a: RecordingAgent): boolean => a.ready && a.prompt_ready !== false;

export function firstCrew(
  agents: readonly RecordingAgent[],
  auto: string,
  pref: CrewPref,
  project: string,
): Crew | null {
  const usable = (name: string) => agents.some((a) => a.name === name && agentUsable(a));
  const last = pref.recent.find((c) => c.project === project && usable(c.agent));
  const any = last ?? pref.recent.find((c) => usable(c.agent));
  if (any) return { agent: any.agent, executor: any.executor };
  const first = agents.find((a) => a.type === auto) ?? agents.at(0);
  return first
    ? { agent: first.name || first.type, executor: cleanExecutor(first.executor) }
    : null;
}

export function credentialOf(
  choices: ExecutorChoices | null,
  e: Pick<Executor, "engine" | "profile">,
): Credential | null {
  const mine = (choices?.credentials ?? []).filter((c) => c.engine === e.engine);
  if (e.profile) return mine.find((c) => c.profile === e.profile) ?? null;
  return mine.find((c) => c.own) ?? mine.find((c) => c.default) ?? null;
}

export function executorProblem(choices: ExecutorChoices | null, e: Executor): string {
  if (!choices || isSame(e)) return "";
  if (e.kind === "decision") {
    const d = choices.decision.find((x) => x.provider === e.provider);
    return d?.ready ? "" : (d?.reason ?? t("tests.crew.gone"));
  }
  const c = credentialOf(choices, e);
  return c?.ready ? "" : (c?.reason ?? t("tests.crew.gone"));
}

export function suggestedModel(choices: ExecutorChoices | null): Executor | null {
  const c = choices?.credentials.find((x) => x.ready && x.suggested_model);
  return c ? modelOf(c, c.suggested_model) : null;
}

export function modelOf(c: Credential, model: string): Executor {
  const e: Executor = { kind: "model", engine: c.engine, model };
  return c.own || !c.profile ? e : { ...e, profile: c.profile };
}

export function executorName(e: Executor, choices: ExecutorChoices | null = null): string {
  if (isSame(e)) return "";
  if (e.kind === "model") return e.model ?? "";
  const label = choices?.decision.find((d) => d.provider === e.provider)?.label;
  return label ?? decisionName(e.provider ?? "");
}

const DECISION_NAMES: Record<string, string> = { jev: "Jev" }; // i18n-ignore product names

const decisionName = (provider: string): string => DECISION_NAMES[provider] ?? provider;

export function executorIcon(e: Executor): string {
  if (isSame(e)) return "bot";
  return e.kind === "decision" ? "zap" : "feather";
}

const KIND_KEYS: Partial<Record<string, string>> = {
  subscription: "tests.crew.kind.subscription",
  api_key: "tests.crew.kind.api_key",
  machine: "tests.crew.kind.machine",
  cloud: "tests.crew.kind.cloud",
  federation: "tests.crew.kind.federation",
  host: "tests.crew.kind.host",
};

export function credentialLabel(c: Credential): string {
  const kind = t(KIND_KEYS[c.kind] ?? "tests.crew.kind.api_key");
  return c.name ? t("tests.crew.credential", { name: c.name, kind }) : kind;
}

export interface RecordingAgentsView {
  agents: RecordingAgent[];
  auto: string;
}

export async function loadTesters(): Promise<RecordingAgentsView> {
  const r = await api.get<{ agents: RecordingAgent[] | null; auto: string }>(
    "/evidence/recording-agents",
  );
  return { agents: r.agents ?? [], auto: r.auto };
}

export async function loadExecutors(agent: string): Promise<ExecutorChoices> {
  const r = await api.get<{ credentials: Credential[] | null; decision: DecisionModel[] | null }>(
    `/evidence/executors?agent=${encodeURIComponent(agent)}`,
  );
  return { credentials: r.credentials ?? [], decision: r.decision ?? [] };
}

export async function loadCredentialModels(profile: string): Promise<string[]> {
  const r = await api.get<{ models: string[] | null }>(
    `/evidence/executors/models?profile=${encodeURIComponent(profile)}`,
  );
  return r.models ?? [];
}
