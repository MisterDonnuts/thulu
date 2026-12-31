import { t } from "../i18n";
import { agentChipHTML } from "./chips";
import { historyActor } from "./history";
import type { LogEntry } from "./ui/log";
import { badgeHTML } from "./ui/badge";
import { buttonHTML } from "./ui/button";
import { esc } from "./ui/dom";

export const EVENT_KIND = {
  task_created: "tasks.runs.event_kinds.task_created",
  stage_entered: "tasks.runs.event_kinds.stage_entered",
  agent_run_started: "tasks.runs.event_kinds.agent_run_started",
  agent_prompt: "tasks.runs.event_kinds.agent_prompt",
  agent_run_finished: "tasks.runs.event_kinds.agent_run_finished",
  mention_started: "tasks.runs.event_kinds.mention_started",
  mention_finished: "tasks.runs.event_kinds.mention_finished",
  auditor_prompt: "tasks.runs.event_kinds.auditor_prompt",
  auditor_verdict: "tasks.runs.event_kinds.auditor_verdict",
  auditor_run_started: "tasks.runs.event_kinds.auditor_run_started",
  auditor_run_finished: "tasks.runs.event_kinds.auditor_run_finished",
  auditor_skipped: "tasks.runs.event_kinds.auditor_skipped",
  flag_raised: "tasks.runs.event_kinds.flag_raised",
  flag_resolved: "tasks.runs.event_kinds.flag_resolved",
  question_asked: "tasks.runs.event_kinds.question_asked",
  question_answered: "tasks.runs.event_kinds.question_answered",
  question_canceled: "tasks.runs.event_kinds.question_canceled",
  run_awaiting_input: "tasks.runs.event_kinds.run_awaiting_input",
  approval_requested: "tasks.runs.event_kinds.approval_requested",
  approval_decided: "tasks.runs.event_kinds.approval_decided",
  approval_reset: "tasks.runs.event_kinds.approval_reset",
  approval_waived: "tasks.runs.event_kinds.approval_waived",
  approval_deleted: "tasks.runs.event_kinds.approval_deleted",
  thread_resolved: "tasks.runs.event_kinds.thread_resolved",
  thread_applied: "tasks.runs.event_kinds.thread_applied",
  branch_created: "tasks.runs.event_kinds.branch_created",
  pr_opened: "tasks.runs.event_kinds.pr_opened",
  branch_merged: "tasks.runs.event_kinds.branch_merged",
  section_updated: "tasks.runs.event_kinds.section_updated",
  checklist_toggled: "tasks.runs.event_kinds.checklist_toggled",
  dep_added: "tasks.runs.event_kinds.dep_added",
  dep_removed: "tasks.runs.event_kinds.dep_removed",
  dep_resolved: "tasks.runs.event_kinds.dep_resolved",
  test_case_added: "tasks.runs.event_kinds.test_case_added",
  test_case_updated: "tasks.runs.event_kinds.test_case_updated",
  test_case_deleted: "tasks.runs.event_kinds.test_case_deleted",
  test_case_run: "tasks.runs.event_kinds.test_case_run",
  conversation_message: "tasks.runs.event_kinds.conversation_message",
  credential_blocked: "tasks.runs.event_kinds.credential_blocked",
  run_queued: "tasks.runs.event_kinds.run_queued",
  run_not_started: "tasks.runs.event_kinds.run_not_started",
  run_queue_canceled: "tasks.runs.event_kinds.run_queue_canceled",
  run_outlived: "tasks.runs.event_kinds.run_outlived",
  stage_launch_deferred: "tasks.runs.event_kinds.stage_launch_deferred",
  preview_url: "tasks.runs.event_kinds.preview_url",
  subtasks_reordered: "tasks.runs.event_kinds.subtasks_reordered",
  stage_skip_added: "tasks.runs.event_kinds.stage_skip_added",
  stage_skip_removed: "tasks.runs.event_kinds.stage_skip_removed",
  stage_skipped: "tasks.runs.event_kinds.stage_skipped",
  stage_verdict: "tasks.runs.event_kinds.stage_verdict",
  kick_back_limit: "tasks.runs.event_kinds.kick_back_limit",
  kick_back_reset: "tasks.runs.event_kinds.kick_back_reset",
  relaunch_requested: "tasks.runs.event_kinds.relaunch_requested",
  flow_flags_set: "tasks.runs.event_kinds.flow_flags_set",
  task_blocked: "tasks.runs.event_kinds.task_blocked",
  resources_released: "tasks.runs.event_kinds.resources_released",
  tests_locked: "tasks.runs.event_kinds.tests_locked",
  pr_ready: "tasks.runs.event_kinds.pr_ready",
  locked_tests_unchecked: "tasks.runs.event_kinds.locked_tests_unchecked",
  runner_warning: "tasks.runs.event_kinds.runner_warning",
  runner_stopped: "tasks.runs.event_kinds.runner_stopped",
  criteria_changed: "tasks.runs.event_kinds.criteria_changed",
  test_cases_access_given: "tasks.runs.event_kinds.test_cases_access_given",
} as const;
const RUNS = new Set([
  "agent_run_started",
  "agent_run_finished",
  "auditor_run_started",
  "auditor_run_finished",
]);
const PROMPTS = new Set(["agent_prompt", "auditor_prompt"]);

export const eventKindLabel = (kind: string): string =>
  kind in EVENT_KIND ? t(EVENT_KIND[kind as keyof typeof EVENT_KIND]) : kind;

export interface RawTaskEvent {
  id: string;
  kind: string;
  actor?: string;
  summary?: string;
  created_at: string;
  ref_id?: string;
  payload?: Record<string, unknown> | null;
}

export interface TaskLogItem {
  id: string;
  opens: "" | "logs" | "prompt";
  instanceID: string;
  containerID: string;
  prompt: string;
}

export interface TaskLogOptions {
  containers: Record<string, string>;
  text(e: RawTaskEvent): string;
  stageHTML(stage: string): string;
}

export interface TaskLog {
  entries: LogEntry[];
  items: Map<string, TaskLogItem>;
}

export function eventOpenLabel(opens: TaskLogItem["opens"], open: boolean): string {
  if (opens === "prompt") return open ? t("tasks.runs.hide_prompt") : t("tasks.runs.view_prompt");
  return open ? t("tasks.runs.hide_logs") : t("tasks.runs.view_logs");
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function taskLog(events: RawTaskEvent[], o: TaskLogOptions): TaskLog {
  const items = new Map<string, TaskLogItem>();
  const entries = events
    .slice()
    .reverse()
    .map((e): LogEntry => {
      const p = e.payload ?? {};
      const run = RUNS.has(e.kind);
      const asked = PROMPTS.has(e.kind);
      const instanceID = [str(p.instance_id), e.ref_id].find(Boolean) ?? "";
      const containerID = run ? str(p.container_id) || o.containers[instanceID] || "" : "";
      const prompt = asked ? str(p.prompt) : "";
      const opens = containerID ? "logs" : prompt ? "prompt" : "";
      items.set(e.id, {
        id: e.id,
        opens,
        instanceID: run ? instanceID : "",
        containerID,
        prompt,
      });

      const detail = [o.text(e), e.summary].find(Boolean) ?? "";
      const entry: LogEntry = {
        key: e.id,
        at: e.created_at,
        title: eventKindLabel(e.kind),
        meta: historyActor(e.actor),
        detail,
      };
      if (!run && !asked) {
        entry.same = [e.kind, e.actor, detail].join("\n");
        return entry;
      }
      const stage = str(p.stage);
      const agent = str(p.agent);
      const chip = agent
        ? agentChipHTML(agent, {
            size: "sm",
            title: instanceID ? t("tasks.runs.instance", { id: instanceID }) : undefined,
          })
        : "";
      const exit =
        run && typeof p.exit === "number"
          ? badgeHTML(t("tasks.runs.exit", { code: p.exit }), p.exit === 0 ? "ok" : "danger", {
              size: "sm",
              mono: true,
            })
          : "";
      const badges = (stage ? o.stageHTML(stage) : "") + chip + exit;
      if (badges) entry.badgeHTML = `<span class="tl-badges">${badges}</span>`;
      if (agent && e.actor === `agent:${agent}`) delete entry.meta;
      if (!opens) return entry;
      entry.bodyHTML = `<p>${esc(detail)}</p><div data-event-panel="${esc(e.id)}"></div>`;
      entry.actionsHTML = buttonHTML({
        label: eventOpenLabel(opens, false),
        variant: "ghost",
        size: "sm",
        attrs: { "data-event-open": e.id },
      });
      return entry;
    });
  return { entries, items };
}
