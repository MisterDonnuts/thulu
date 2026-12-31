import { t } from "../i18n";
import { batchCount, isJSONOutput, parsePayload, stepSummary } from "./automation-editor";
import { runStatusBadge, stepStatusBadge } from "./badges";
import { loadErrorHTML } from "./load-state";
import { runDuration } from "./time";
import { buttonHTML } from "./ui/button";
import { codeBlockHTML, type CodeTone } from "./ui/code";
import { disclosureHTML } from "./ui/disclosure";
import { esc } from "./ui/dom";
import type { LogEntry } from "./ui/log";
import { noteHTML } from "./ui/note";
import { cellCodeHTML, tableHTML } from "./ui/table";

export interface RunStep {
  id: string;
  seq: number;
  step_id: string;
  kind: string;
  status: string;
  started_at: string;
  finished_at?: string;
  output?: string;
  error?: string;
}

export interface Run {
  id: string;
  status: string;
  trigger: string;
  reason?: string;
  started_at: string;
  finished_at?: string;
  error?: string;
  agent_runs: number;
  items_emitted: number;
  payload?: string;
  steps?: RunStep[];
}

const TRIGGER_LABEL: Record<string, string> = {
  schedule: "automations.trigger.schedule",
  event: "automations.trigger.event",
  metric: "automations.trigger.metric",
  manual: "automations.trigger.manual",
  test: "automations.trigger.test",
};
export function triggerLabel(kind: string): string {
  const key = TRIGGER_LABEL[kind];
  return key ? t(key) : kind;
}

function outputHTML(text: string, tone: CodeTone = "neutral", cls = "step-log"): string {
  return codeBlockHTML({ text, multiline: true, maxHeight: "sm", tone, cls });
}

function payloadHTML(r: Run): string {
  const payload = parsePayload(r.payload);
  if (!payload || Object.keys(payload).length === 0) return "";
  const count = batchCount(payload);
  const batched =
    count > 1
      ? noteHTML({ tag: "div", tone: "neutral", text: t("automations.runs.batched", { count }) })
      : "";
  const data = disclosureHTML({
    variant: "code",
    summary: t("automations.runs.trigger_data"),
    bodyHTML: outputHTML(JSON.stringify(payload, null, 2)),
  });
  return `<div class="run-payload">${batched}${data}</div>`;
}

function stepOutputHTML(s: RunStep): string {
  if (!s.output) return "";
  const sum = stepSummary(s);
  const text = sum
    ? noteHTML({
        tag: "div",
        tone: "neutral",
        ...(sum.href
          ? { html: `<a href="${esc(sum.href)}">${esc(sum.text)}</a>` }
          : { text: sum.text }),
      })
    : "";
  if (!isJSONOutput(s.output)) return text + outputHTML(s.output);
  const raw = disclosureHTML({
    variant: "code",
    summary: t("automations.runs.raw_output"),
    bodyHTML: outputHTML(s.output),
    open: !sum,
  });
  return text + raw;
}

function stepsHTML(steps: RunStep[] | undefined): string {
  if (steps?.length) {
    return tableHTML(
      [
        { label: t("automations.runs.status"), width: "shrink" },
        { label: t("automations.runs.step") },
      ],
      steps.map((s) => ({
        cells: [
          { html: stepStatusBadge(s.status) },
          {
            html:
              cellCodeHTML(`${s.step_id} · ${s.kind}`) +
              (s.error ? outputHTML(s.error, "danger") : "") +
              stepOutputHTML(s),
          },
        ],
      })),
      { noHead: true, top: true, compact: true },
    );
  }
  const text = steps ? t("automations.runs.no_steps") : t("common.status.loading");
  return `<p class="muted">${esc(text)}</p>`;
}

export function runBodyHTML(r: Run, failed?: unknown): string {
  return (
    (r.error ? outputHTML(r.error, "danger", "run-log") : "") +
    (r.reason ? `<p class="run-log">${esc(r.reason)}</p>` : "") +
    payloadHTML(r) +
    (failed !== undefined && !r.steps
      ? loadErrorHTML(t("automations.errors.run"), failed)
      : stepsHTML(r.steps))
  );
}

export function runEntry(r: Run, failed?: unknown): LogEntry {
  const agents = Number(r.agent_runs) || 0;
  const meta = [
    r.finished_at ? runDuration(r.started_at, r.finished_at) : "",
    agents ? t("automations.runs.agent_runs", { count: agents }) : "",
  ];
  const skipped = r.status === "skipped";
  return {
    key: r.id,
    at: r.started_at,
    title: triggerLabel(r.trigger),
    badgeHTML: runStatusBadge(r.status),
    meta: skipped ? undefined : meta.filter(Boolean).join(" · ") || undefined,
    detail: [r.error, r.reason].find(Boolean),
    bodyHTML: runBodyHTML(r, failed),
    actionsHTML:
      r.status === "running"
        ? buttonHTML({
            label: t("common.buttons.cancel"),
            size: "sm",
            attrs: { "data-run-cancel": r.id },
          })
        : undefined,
    same: skipped ? JSON.stringify([r.trigger, r.reason]) : undefined,
  };
}
