import { t } from "../i18n";
import { fmtMs } from "./time";
import { badgeHTML, type BadgeTone } from "./ui/badge";
import { buttonHTML } from "./ui/button";
import { esc } from "./ui/dom";
import type { LogEntry } from "./ui/log";

export function eventDescription(event: string): string {
  switch (event) {
    case "task.created":
      return t("lib.webhooks.events.task_created");
    case "task.stage_changed":
      return t("lib.webhooks.events.task_stage_changed");
    case "task.deleted":
      return t("lib.webhooks.events.task_deleted");
    case "chat.message":
      return t("lib.webhooks.events.chat_message");
    case "stages.changed":
      return t("lib.webhooks.events.stages_changed");
    case "boards.changed":
      return t("lib.webhooks.events.boards_changed");
    case "task_types.changed":
      return t("lib.webhooks.events.task_types_changed");
    case "question.asked":
      return t("lib.webhooks.events.question_asked");
    case "question.answered":
      return t("lib.webhooks.events.question_answered");
    case "question.canceled":
      return t("lib.webhooks.events.question_canceled");
    case "approval.requested":
      return t("lib.webhooks.events.approval_requested");
    case "approval.decided":
      return t("lib.webhooks.events.approval_decided");
    default:
      return "";
  }
}

export interface TestDelivery {
  success: boolean;
  status_code?: number;
  duration_ms?: number;
  error?: string;
}

export function testResultToast(r: TestDelivery): { text: string; ok: boolean } {
  if (r.success) {
    return {
      ok: true,
      text: t("lib.webhooks.test.ok", { status: r.status_code ?? 0, ms: r.duration_ms ?? 0 }),
    };
  }
  if (r.status_code) {
    return { ok: false, text: t("lib.webhooks.test.failed_status", { status: r.status_code }) };
  }
  if (r.error) return { ok: false, text: t("lib.webhooks.test.failed_error", { error: r.error }) };
  return { ok: false, text: t("lib.webhooks.test.failed") };
}

export interface Delivery {
  id: string;
  event: string;
  status_code: number;
  attempt: number;
  duration_ms: number;
  error?: string;
  delivered: boolean;
  created_at: string;
  state?: "delivered" | "retrying" | "retried" | "failed";
  retryable?: boolean;
}

const stateOf = (d: Delivery) => d.state ?? (d.delivered ? "delivered" : "failed");

export function deliveryState(d: Delivery): string {
  switch (stateOf(d)) {
    case "delivered":
      return t("lib.webhooks.deliveries.state_delivered");
    case "retrying":
      return t("lib.webhooks.deliveries.state_retrying");
    case "retried":
      return t("lib.webhooks.deliveries.state_retried");
    case "failed":
      return t("lib.webhooks.deliveries.state_failed");
  }
}

export function canRetryDelivery(d: Delivery): boolean {
  return d.retryable ?? !d.delivered;
}

export function deliveriesPending(list: Delivery[]): boolean {
  return list.some((d) => d.state === "retrying");
}

export function deliveryResult(d: Delivery): string {
  if (d.status_code) return t("lib.webhooks.deliveries.http", { status: d.status_code });
  if (d.error) return d.error;
  return t("lib.webhooks.deliveries.no_response");
}

const STATE_TONE: Record<NonNullable<Delivery["state"]>, BadgeTone> = {
  delivered: "ok",
  retrying: "warn",
  retried: "neutral",
  failed: "danger",
};

export function deliveryEntry(d: Delivery): LogEntry {
  const state = stateOf(d);
  return {
    key: d.id,
    at: d.created_at,
    title: d.event,
    titleHTML: `<span class="mono">${esc(d.event)}</span>`,
    badgeHTML: badgeHTML(deliveryState(d), STATE_TONE[state]),
    detail: [
      deliveryResult(d),
      t("lib.webhooks.deliveries.attempt", { number: d.attempt }),
      fmtMs(d.duration_ms),
    ].join(" · "),
    actionsHTML: canRetryDelivery(d)
      ? buttonHTML({
          label: t("settings.webhooks.deliveries.retry"),
          size: "sm",
          cls: "wh-retry-btn",
          attrs: { "data-id": d.id },
        })
      : undefined,
    same: JSON.stringify([d.event, state, d.status_code, d.error]),
  };
}

export function validateWebhookForm(url: string, events: string[]): string | null {
  if (!url) return t("lib.webhooks.errors.url_required");
  try {
    new URL(url);
  } catch {
    return t("lib.webhooks.errors.url_invalid");
  }
  if (events.length === 0) return t("lib.webhooks.errors.events_required");
  return null;
}

export const LEGACY_SIGNING_TITLE = t("lib.webhooks.legacy.title");

export function legacySigningNote(count: number): string | null {
  if (count <= 0) return null;
  return t("lib.webhooks.legacy.note", { count });
}

export function secretRevealLabel(url: string, rotated: boolean): string {
  return rotated
    ? t("lib.webhooks.secret.rotated", { url })
    : t("lib.webhooks.secret.created", { url });
}
