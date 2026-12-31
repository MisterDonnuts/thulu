import { locale, t } from "../i18n";
import { api, ApiError } from "./api";
import { fmtDateClock } from "./time";
import { badgeHTML } from "./ui/badge";
import { buttonHTML } from "./ui/button";
import { esc } from "./ui/dom";
import type { ListRowOptions } from "./ui/list-row";
import type { LogEntry, LogPage } from "./ui/log";

export const ASSISTANT_KIND = "assistant";

export const DEFAULT_RUNS_PER_DAY = 40;
export const DEFAULT_MSGS_PER_HOUR = 6;
export const DEFAULT_ANSWERS_PER_TASK = 3;
export const MAX_RUNS_PER_DAY = 500;
export const MAX_MSGS_PER_HOUR = 60;
export const MAX_ANSWERS_PER_TASK = 20;
export const NOTES_MAX = 8000;

export const ASSISTANT_EXISTS_CODE = "agentstore.errors.assistant_exists";
export const ASSISTANT_BUSY_CODE = "api.assistant.errors.busy";

export type AssistantStatus = "no_agent" | "no_recipient" | "ready";
export type WakeCause = "events" | "requested" | "heartbeat" | "manual";
export type WakeStatus = "started" | "skipped" | "failed";
export type AssistantMaxRole = "" | "developer";

export interface AssistantEvent {
  kind: string;
  task_id?: string;
  task_title?: string;
  detail?: string;
  at: string;
}

export interface AssistantConfig {
  workspace_id: string;
  recipient_owner: string;
  recipient_name: string;
  max_role: string;
  runs_per_day: number;
  msgs_per_hour: number;
  answers_per_task: number;
  quiet_start: string;
  quiet_end: string;
  timezone: string;
  auto_confirm?: boolean;
  notes: string;
  notes_updated_at?: string;
  wake_at?: string;
  wake_reason?: string;
  pending_events: AssistantEvent[] | null;
  last_wake_at?: string;
  failing_since?: string;
}

export interface AssistantWake {
  id: string;
  cause: WakeCause;
  status: WakeStatus;
  detail?: string;
  chat_id?: string;
  events: number;
  created_at: string;
}

export interface AssistantView {
  agent: string;
  status: AssistantStatus;
  config?: AssistantConfig;
  recipient?: { user_id?: string; name: string; email?: string; you?: boolean };
  log_chat_id?: string;
  wakes: AssistantWake[] | null;
  wakes_more?: boolean;
  started_last_24h: number;
}

export interface AssistantGoal {
  id: string;
  title: string;
  board_id: string;
  status: "open" | "done" | "dropped";
  summary?: string;
  done: number;
  total: number;
  moving: number;
  waiting: number;
}

export interface QuietHours {
  start: string;
  end: string;
  timezone: string;
}

export interface AssistantSettingsBody {
  recipient_user_id?: string;
  max_role: AssistantMaxRole;
  runs_per_day: number;
  msgs_per_hour: number;
  answers_per_task: number;
  quiet_start: string;
  quiet_end: string;
  timezone: string;
  auto_confirm: boolean;
}

export interface RecipientCandidate {
  user_id: string;
  role: string;
  name?: string;
  email?: string;
}

export const WAKE_CAUSE_KEYS: Record<WakeCause, string> = {
  events: "lib.assistant.cause.events",
  requested: "lib.assistant.cause.requested",
  heartbeat: "lib.assistant.cause.heartbeat",
  manual: "lib.assistant.cause.manual",
};
export const WAKE_STATUS_KEYS: Record<WakeStatus, string> = {
  started: "lib.assistant.status.started",
  skipped: "lib.assistant.status.skipped",
  failed: "lib.assistant.status.failed",
};
export const WAKE_STATUS_TONE: Record<WakeStatus, "ok" | "muted" | "danger"> = {
  started: "ok",
  skipped: "muted",
  failed: "danger",
};

export const GOAL_STATUS_KEYS: Record<AssistantGoal["status"], string> = {
  open: "lib.assistant.goal_status.open",
  done: "lib.assistant.goal_status.done",
  dropped: "lib.assistant.goal_status.dropped",
};
export const GOAL_STATUS_TONE: Record<AssistantGoal["status"], "accent" | "ok" | "muted"> = {
  open: "accent",
  done: "ok",
  dropped: "muted",
};

export function isAssistant(a: { kind?: string } | null | undefined): boolean {
  return a?.kind === ASSISTANT_KIND;
}

export function workspaceAssistant<A extends { kind?: string }>(
  agents: readonly A[],
): A | undefined {
  return agents.find(isAssistant);
}

export function errorCode(e: unknown): string {
  if (!(e instanceof ApiError)) return "";
  const body = e.body as { code?: unknown } | undefined;
  return typeof body?.code === "string" ? body.code : "";
}

const RECIPIENT_ROLES = ["developer", "admin", "owner"];

export function recipientChoices<M extends RecipientCandidate>(members: readonly M[]): M[] {
  return members
    .filter((m) => RECIPIENT_ROLES.includes(m.role))
    .sort((a, b) => memberLabel(a).localeCompare(memberLabel(b), locale));
}

export function memberLabel(m: { user_id: string; name?: string; email?: string }): string {
  if (m.name && m.email && m.name !== m.email)
    return t("lib.assistant.member_label", { name: m.name, email: m.email });
  if (m.name) return m.name;
  if (m.email) return m.email;
  return m.user_id;
}

export function parseLimit(raw: string, max: number): number | null {
  const v = raw.trim();
  if (!v) return 0;
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

export function maxRoleOf(v: string): AssistantMaxRole {
  return v === "developer" ? "developer" : "";
}

export interface AssistantLimits {
  runsPerDay: number;
  msgsPerHour: number;
  answersPerTask: number;
}

export function settingsBody(
  recipient: string,
  maxRole: string,
  limits: AssistantLimits,
  quiet: QuietHours,
  autoConfirm = false,
): AssistantSettingsBody {
  return {
    ...(recipient ? { recipient_user_id: recipient } : {}),
    max_role: maxRoleOf(maxRole),
    runs_per_day: limits.runsPerDay,
    msgs_per_hour: limits.msgsPerHour,
    answers_per_task: limits.answersPerTask,
    quiet_start: quiet.start,
    quiet_end: quiet.end,
    timezone: quiet.timezone,
    auto_confirm: autoConfirm,
  };
}

export function quietHours(
  start: string,
  end: string,
  saved: Pick<AssistantConfig, "quiet_start" | "quiet_end" | "timezone"> | undefined,
  browserZone: string,
): QuietHours | null {
  if (!start !== !end) return null;
  if (!start) return { start: "", end: "", timezone: "" };
  const kept = saved?.timezone && saved.quiet_start === start && saved.quiet_end === end;
  return { start, end, timezone: kept ? saved.timezone : browserZone };
}

export function wakeEntry(w: AssistantWake): LogEntry {
  return {
    key: w.id,
    at: w.created_at,
    title: t(WAKE_CAUSE_KEYS[w.cause]),
    badgeHTML: badgeHTML(t(WAKE_STATUS_KEYS[w.status]), WAKE_STATUS_TONE[w.status], {
      size: "sm",
    }),
    meta: w.events ? t("lib.assistant.wake_events", { count: w.events }) : undefined,
    detail: w.detail,
    actionsHTML: w.chat_id
      ? buttonHTML({
          label: t("lib.assistant.open_chat"),
          variant: "ghost",
          size: "sm",
          attrs: { "data-as-chat": w.chat_id },
        })
      : undefined,
    same: JSON.stringify([w.cause, w.status, w.events, w.detail ?? ""]),
  };
}

export async function olderWakes(last: LogEntry): Promise<LogPage> {
  const page = await api.get<{ wakes: AssistantWake[]; more: boolean }>(
    `/assistant/wakes?before=${encodeURIComponent(last.key)}`,
  );
  return { entries: page.wakes.map(wakeEntry), more: page.more };
}

export function goalRow(g: AssistantGoal): ListRowOptions {
  const open = g.status === "open";
  const meta = [
    t("lib.assistant.goal_progress", { done: g.done, count: g.total }),
    open && g.moving ? t("lib.assistant.goal_moving", { count: g.moving }) : "",
    open && g.waiting ? t("lib.assistant.goal_waiting", { count: g.waiting }) : "",
  ];
  return {
    title: g.title,
    titleHref: g.board_id ? `/tasks/?board=${encodeURIComponent(g.board_id)}` : undefined,
    badgesHTML: badgeHTML(t(GOAL_STATUS_KEYS[g.status]), GOAL_STATUS_TONE[g.status], {
      size: "sm",
    }),
    metaHTML: [meta.filter(Boolean).join(" · "), g.summary ?? ""]
      .filter(Boolean)
      .map(esc)
      .join("<br>"),
  };
}

export function whenText(iso: string | undefined): string {
  return iso && !Number.isNaN(Date.parse(iso)) ? fmtDateClock(iso, "short") : "";
}
