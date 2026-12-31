import { t } from "../i18n";
import { relTime } from "./activity";
import type { EngineState } from "./runners";

export interface KeyKind {
  id: string;
  label: string;
  prefix: string;
  federated?: boolean;
  owner_only?: boolean;
}

export interface EngineInfo {
  name: string;
  label: string;
  provider: string;
  providers?: string[];
  key_kinds?: KeyKind[];
  models?: string[];
  is_default?: boolean;
  effort?: boolean;
  base_url?: boolean;
  org_id?: boolean;
  auth_header?: boolean;
  host_fallback?: boolean;
  fallback_model?: string;
  machine_login?: boolean;
  machine_login_command?: string;
}

export interface LLMProfile {
  id: string;
  name: string;
  engine: string;
  model?: string;
  effort?: string;
  base_url?: string;
  org_id?: string;
  provider?: string;
  auth_header?: string;
  region?: string;
  project_id?: string;
  small_fast_model?: string;
  key_hint?: string;
  has_key?: boolean;
  is_default?: boolean;
  bound_agents?: string[] | null;
  last_used_at?: string;
  key_state?: "valid" | "invalid" | "unreachable" | "unchecked";
  key_checked_at?: string;
  key_reason?: KeyReason;
  key_status?: number;
  key_host?: string;
  refused_status?: number;
  refused_at?: string;
  federation?: FederationSettings;
  runner_id?: string;
  runner_name?: string;
  engine_state?: EngineState;
}

export interface FederationSettings {
  federation_rule_id: string;
  organization_id: string;
  service_account_id: string;
  workspace_id?: string;
}

export type KeyReason =
  "no_upstream" | "not_checkable" | "endpoint_refused" | "no_answer" | "rejected" | "unexpected";

export interface AgentLite {
  name: string;
  engine?: string;
}

export function agentsOnDefault(
  engineName: string,
  profiles: LLMProfile[],
  agents: AgentLite[],
  engines: EngineInfo[],
): string[] {
  const bound = new Set(profiles.flatMap((p) => p.bound_agents ?? []));
  const fallback = engines.find((e) => e.is_default)?.name ?? "";
  return agents
    .filter((a) => {
      const engine = [a.engine, fallback].find(Boolean) ?? "";
      return !bound.has(a.name) && engine === engineName;
    })
    .map((a) => a.name);
}

const EFFORT_LABELS: Record<string, string> = {
  low: t("lib.llm_profiles.effort.low"),
  medium: t("lib.llm_profiles.effort.medium"),
  high: t("lib.llm_profiles.effort.high"),
};

export function effortLabel(effort: string): string {
  return EFFORT_LABELS[effort] ?? effort;
}

export function keyNoteTone(p: LLMProfile): "danger" | "warn" {
  return p.refused_status || p.key_state === "invalid" ? "danger" : "warn";
}

export function canRecheck(p: LLMProfile): boolean {
  return !!p.has_key && p.key_reason !== "not_checkable";
}

export function keyTrouble(
  p: LLMProfile | undefined,
): { tone: "danger" | "warn"; text: string } | null {
  if (!p) return null;
  if (p.refused_status) return { tone: "danger", text: refusedText(p) };
  if (p.key_state === "invalid" || p.key_state === "unreachable")
    return { tone: keyNoteTone(p), text: keyNoteText(p) };
  return null;
}

export function keyRejected(p: LLMProfile | undefined): boolean {
  return keyTrouble(p)?.tone === "danger";
}

export function keyNoteText(p: LLMProfile): string {
  const status = p.key_status ?? 0;
  switch (p.key_reason) {
    case "no_upstream":
      return t("lib.llm_profiles.key.note.no_upstream");
    case "not_checkable":
      return t("lib.llm_profiles.key.note.not_checkable");
    case "endpoint_refused":
      return t("lib.llm_profiles.key.note.endpoint_refused");
    case "no_answer":
      return p.key_host
        ? t("lib.llm_profiles.key.note.no_answer", { host: p.key_host })
        : t("lib.llm_profiles.key.note.no_answer_unnamed");
    case "rejected":
      return t("lib.llm_profiles.key.note.rejected", { status });
    case "unexpected":
      return t("lib.llm_profiles.key.note.unexpected", { status });
    case undefined:
    default:
      return "";
  }
}

export function refusedText(p: LLMProfile): string {
  if (!p.refused_status) return "";
  const at = p.refused_at;
  return at && !at.startsWith("0001")
    ? t("lib.llm_profiles.key.refused_when", { status: p.refused_status, when: relTime(at) })
    : t("lib.llm_profiles.key.refused_note", { status: p.refused_status });
}

export function profileModelText(model: string | undefined, fallback: string | undefined): string {
  if (model) return model;
  return fallback
    ? t("lib.llm_profiles.model.engine_default", { model: fallback })
    : t("lib.llm_profiles.model.cli_default");
}

export function isCloudProvider(p: string | undefined): boolean {
  return p === "bedrock" || p === "vertex";
}

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: t("lib.llm_profiles.providers.anthropic"),
  openai: t("lib.llm_profiles.providers.openai"),
  "openai-compatible": t("lib.llm_profiles.providers.openai-compatible"),
  bedrock: t("lib.llm_profiles.providers.bedrock"),
  vertex: t("lib.llm_profiles.providers.vertex"),
};

export function providerLabel(p: string): string {
  return PROVIDER_LABELS[p] ?? p;
}
