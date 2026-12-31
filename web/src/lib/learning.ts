import { locale, t } from "../i18n";
import { fmtDate } from "./time";
import {
  badgeHTML,
  calloutHTML,
  codeBlockHTML,
  emptyStateHTML,
  esc,
  listRowHTML,
  logHTML,
  tableHTML,
  type LogEntry,
} from "./ui";

export type ProposalStatus = "pending" | "approved" | "rejected" | "expired";
export type TargetType =
  "project_rule" | "project_doc" | "skill" | "gates_profile" | "agent_prompt" | "team_convention";

export interface Evidence {
  text?: string;
  input?: string;
  fix?: string;
  error?: string;
  files?: string[];
  count?: number;
  value?: number;
  limit?: number;
  ref?: string;
  where?: string;
  mark?: { kind: string; summary: string; why_useful: string; scope: string; evidence?: string[] };
}

export interface Signal {
  id: string;
  task_id: string;
  agent?: string;
  stage?: string;
  type: string;
  weight: number;
  evidence: Evidence;
  at: string;
}

export interface Proposal {
  id: string;
  task_ids: string[];
  target_type: TargetType;
  target: string;
  name?: string;
  operation: "create" | "patch" | "delete" | "suggest";
  title: string;
  description?: string;
  old_text?: string;
  new_text: string;
  rationale: string;
  signals: Signal[];
  confidence: "high" | "low";
  warnings: string[];
  status: ProposalStatus;
  reason?: string;
  seen_in: number;
  created_at: string;
  decided_at?: string;
  decided_by?: string;
  recurred?: number;
}

export interface Review {
  id: string;
  status: string;
  score: number;
  model?: string;
  cost_usd: number;
  lessons: number;
  error?: string;
  created_at: string;
}

export interface Rate {
  key: string;
  approved: number;
  rejected: number;
  expired: number;
  pending: number;
  acceptance: number;
}

export interface Stats {
  by_target: Rate[];
  by_signal: Rate[];
  decided: number;
  acceptance: number;
  team_conventions: number;
  month_cost_usd: number;
  months: Array<{ month: string; cost_usd: number; reviews: number }>;
  reviews: number;
}

export interface LearningSettings {
  enabled: boolean;
  marks_enabled: boolean;
  trigger_score: number;
  curator_profile: string;
  curator_model: string;
  monthly_budget_usd: number;
  max_marks_per_run: number;
  auto_apply: boolean;
}

export const STATUSES: ProposalStatus[] = ["pending", "approved", "rejected", "expired"];

const TARGET_LABEL: Record<TargetType, () => string> = {
  project_rule: () => t("lib.learning.target.project_rule"),
  project_doc: () => t("lib.learning.target.project_doc"),
  skill: () => t("lib.learning.target.skill"),
  gates_profile: () => t("lib.learning.target.gates_profile"),
  agent_prompt: () => t("lib.learning.target.agent_prompt"),
  team_convention: () => t("lib.learning.target.team_convention"),
};

const SIGNAL_LABEL: Record<string, () => string> = {
  mark: () => t("lib.learning.signal.mark"),
  error_fix: () => t("lib.learning.signal.error_fix"),
  error_repeat: () => t("lib.learning.signal.error_repeat"),
  edit_failed: () => t("lib.learning.signal.edit_failed"),
  question: () => t("lib.learning.signal.question"),
  human_correction: () => t("lib.learning.signal.human_correction"),
  gate_kickback: () => t("lib.learning.signal.gate_kickback"),
  unused_knowledge: () => t("lib.learning.signal.unused_knowledge"),
  long_exploration: () => t("lib.learning.signal.long_exploration"),
  cost_outlier: () => t("lib.learning.signal.cost_outlier"),
  runner_cut: () => t("lib.learning.signal.runner_cut"),
};

const WARNING_LABEL: Record<string, () => string> = {
  injection: () => t("lib.learning.warning.injection"),
  external_origin: () => t("lib.learning.warning.external_origin"),
  unknown_host: () => t("lib.learning.warning.unknown_host"),
};

const REVIEW_LABEL: Record<string, () => string> = {
  queued: () => t("lib.learning.review.queued"),
  running: () => t("lib.learning.review.running"),
  done: () => t("lib.learning.review.done"),
  failed: () => t("lib.learning.review.failed"),
  waiting_budget: () => t("lib.learning.review.waiting_budget"),
};

const STATUS_LABEL: Record<ProposalStatus, () => string> = {
  pending: () => t("lib.learning.status.pending"),
  approved: () => t("lib.learning.status.approved"),
  rejected: () => t("lib.learning.status.rejected"),
  expired: () => t("lib.learning.status.expired"),
};

export const statusLabel = (s: ProposalStatus): string => STATUS_LABEL[s]();
export const targetLabel = (tt: string): string =>
  tt in TARGET_LABEL ? TARGET_LABEL[tt as TargetType]() : tt;
export const signalLabel = (s: string): string => (SIGNAL_LABEL[s] ?? (() => s))();

export const applies = (p: Proposal): boolean =>
  p.target_type === "project_rule" || p.target_type === "project_doc" || p.target_type === "skill";

export function targetText(p: Proposal, projects: Map<string, string>): string {
  const project = projects.get(p.target) ?? p.target;
  switch (p.target_type) {
    case "project_rule":
      return t("lib.learning.where.rules", { project });
    case "project_doc":
      return t("lib.learning.where.doc", { project, name: p.name ?? "" });
    case "skill":
      return t("lib.learning.where.skill", { name: p.target });
    case "agent_prompt":
      return t("lib.learning.where.agent", { name: p.target });
    case "gates_profile":
      return t("lib.learning.where.gates", { project });
    case "team_convention":
      return t("lib.learning.where.workspace");
  }
}

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function usd(n: number): string {
  const digits = n < 1 ? 3 : 2;
  return `US$ ${n.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function proposalRowsHTML(
  list: Proposal[],
  projects: Map<string, string>,
  current?: string,
): string {
  if (!list.length) {
    return emptyStateHTML({ size: "inline", icon: "check", title: t("lib.learning.list.empty") });
  }
  return list
    .map((p) => {
      const badges = [
        p.confidence === "high" ? badgeHTML(t("lib.learning.confidence.high"), "ok") : "",
        p.seen_in > 1 ? badgeHTML(t("lib.learning.seen_in", { count: p.seen_in })) : "",
        p.warnings.length ? badgeHTML(t("lib.learning.warned"), "warn") : "",
      ].join("");
      return listRowHTML({
        as: "button",
        title: p.title,
        meta: `${targetText(p, projects)} · ${fmtDate(p.created_at)}`,
        badgesHTML: badges,
        current: p.id === current ? true : undefined,
        attrs: { "data-proposal": p.id },
      });
    })
    .join("");
}

function evidenceText(ev: Evidence): string {
  if (ev.mark) return `${ev.mark.summary} — ${ev.mark.why_useful}`;
  if (ev.fix) return `${ev.input ?? ""} → ${ev.fix}`;
  if (ev.count && ev.input)
    return t("lib.learning.evidence.repeated", { count: ev.count, input: ev.input });
  if (ev.limit && ev.value)
    return t("lib.learning.evidence.over", { value: usd(ev.value), limit: usd(ev.limit) });
  if (ev.limit && ev.count)
    return t("lib.learning.evidence.explored", { count: ev.count, limit: ev.limit });
  return ev.text ?? ev.where ?? (ev.files ?? []).join(", ");
}

function signalEntry(s: Signal, stages: ReadonlyMap<string, string>): LogEntry {
  const text = evidenceText(s.evidence);
  const title = signalLabel(s.type);
  const meta = [
    s.agent,
    s.stage && (stages.get(s.stage) ?? s.stage),
    t("lib.learning.weight", { n: s.weight }),
  ]
    .filter(Boolean)
    .join(" · ");
  const { error } = s.evidence;
  return {
    key: s.id,
    at: s.at,
    title,
    meta,
    detail: text,
    bodyHTML: error
      ? `<p class="log-text">${esc(text)}</p>` +
        codeBlockHTML({ text: error, multiline: true, maxHeight: "sm" })
      : undefined,
    same: error ? undefined : JSON.stringify([title, meta, text]),
  };
}

export function signalsHTML(
  key: string,
  signals: Signal[],
  title: string,
  stages: ReadonlyMap<string, string> = new Map(),
): string {
  return logHTML({
    key: `learning-signals:${key}`,
    label: title,
    title,
    entries: signals.map((s) => signalEntry(s, stages)),
    emptyHTML: `<p class="muted">${esc(t("lib.learning.signals.none"))}</p>`,
  });
}

export function changeHTML(p: Proposal): string {
  if (p.operation === "delete") {
    return `<p>${esc(t("lib.learning.change.delete", { name: p.target }))}</p>`;
  }
  const old = p.old_text
    ? codeBlockHTML({ text: p.old_text, multiline: true, maxHeight: "lg", tone: "danger" })
    : "";
  const label =
    p.operation === "suggest"
      ? t("lib.learning.change.suggest")
      : p.operation === "create"
        ? t("lib.learning.change.create")
        : p.old_text
          ? t("lib.learning.change.replace")
          : t("lib.learning.change.append");
  return `<p>${esc(label)}</p>${old}`;
}

export function warningsHTML(p: Proposal): string {
  if (!p.warnings.length) return "";
  const items = p.warnings.map((w) => `<li>${esc((WARNING_LABEL[w] ?? (() => w))())}</li>`);
  return calloutHTML({ tone: "warn", icon: "warn", bodyHTML: `<ul>${items.join("")}</ul>` });
}

export function ratesHTML(
  rates: Rate[],
  o: { label: string; first: string; name: (key: string) => string },
): string {
  return tableHTML(
    [
      { label: o.first },
      { label: t("lib.learning.rates.approved"), num: true },
      { label: t("lib.learning.rates.rejected"), num: true },
      { label: t("lib.learning.rates.pending"), num: true },
      { label: t("lib.learning.rates.acceptance"), num: true },
    ],
    rates.map((r) => ({
      cells: [
        o.name(r.key),
        r.approved,
        r.rejected,
        r.pending,
        r.approved + r.rejected ? pct(r.acceptance) : "—",
      ],
    })),
    { label: o.label, compact: true, empty: t("lib.learning.list.empty") },
  );
}

const REVIEWS_SENT = 20;

function reviewEntry(r: Review): LogEntry {
  const title = (REVIEW_LABEL[r.status] ?? (() => r.status))();
  const meta = [
    t("lib.learning.review.score", { n: r.score }),
    t("lib.learning.review.lessons", { count: r.lessons }),
    r.cost_usd ? usd(r.cost_usd) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    key: r.id,
    at: r.created_at,
    title,
    meta,
    detail: r.error,
    same: JSON.stringify([title, meta, r.error ?? ""]),
  };
}

export function reviewsHTML(taskID: string, reviews: Review[], title: string): string {
  return logHTML({
    key: `learning-reviews:${taskID}`,
    label: title,
    title,
    entries: reviews.map(reviewEntry),
    cut: REVIEWS_SENT,
    emptyHTML: `<p class="muted">${esc(t("lib.learning.review.none"))}</p>`,
  });
}
