import { t } from "../i18n";
import { taskAnchor } from "./test-cases";
import { badgeHTML } from "./ui/badge";
import { buttonHTML } from "./ui/button";
import { esc } from "./ui/dom";
import type { LogEntry } from "./ui/log";

export interface DecisionRecord {
  id: string;
  credential_id?: string;
  task_id?: string;
  agent?: string;
  stage?: string;
  server?: string;
  tool?: string;
  allowed: boolean;
  reason?: string;
  created_at: string;
  task_title?: string;
  task_board_id?: string;
  stage_label?: string;
}

const REASON_KEY: Record<string, string> = {
  ok: "credentials.reasons.ok",
  no_credential_needed: "credentials.reasons.no_credential_needed",
  no_credential: "credentials.reasons.no_credential",
  ambiguous_credential: "credentials.reasons.ambiguous_credential",
  provider_unsupported: "credentials.reasons.provider_unsupported",
  credential_disabled: "credentials.reasons.credential_disabled",
  credential_expired: "credentials.reasons.credential_expired",
  credential_invalid: "credentials.reasons.credential_invalid",
  tool_disabled_by_policy: "credentials.reasons.tool_disabled_by_policy",
  missing_capability: "credentials.reasons.missing_capability",
  tool_not_in_stage_allowlist: "credentials.reasons.tool_not_in_stage_allowlist",
};

export function reasonText(reason?: string): string {
  const key = REASON_KEY[reason ?? ""];
  return key ? t(key) : (reason ?? "");
}

export function decisionEntry(d: DecisionRecord, credentialName: (id: string) => string): LogEntry {
  const tool = `${d.server ?? "?"}/${d.tool ?? "?"}`;
  const task = d.task_title ?? d.task_id;
  const stage = d.stage_label ?? d.stage;
  const meta = [
    d.credential_id ? credentialName(d.credential_id) : "",
    task,
    task && stage ? t("credentials.decisions.stage", { stage }) : "",
  ].filter(Boolean);
  return {
    key: d.id,
    at: d.created_at,
    title: tool,
    titleHTML: `<span class="mono">${esc(tool)}</span>`,
    badgeHTML: d.allowed
      ? badgeHTML(t("credentials.decisions.allow"), "ok")
      : badgeHTML(t("credentials.decisions.deny"), "danger"),
    meta: meta.join(" · ") || undefined,
    detail: d.reason === "ok" ? undefined : reasonText(d.reason) || undefined,
    actionsHTML:
      d.task_id && d.task_title
        ? buttonHTML({
            iconOnly: true,
            size: "sm",
            icon: "arrow-up-right",
            variant: "ghost",
            href: taskAnchor(d.task_id, d.task_board_id ?? ""),
            label: t("credentials.decisions.open_task", { name: d.task_title }),
          })
        : undefined,
    same: JSON.stringify([tool, d.allowed, d.credential_id, d.task_id, stage, d.reason]),
  };
}
