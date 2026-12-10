// First load, a first load that failed, and a refresh that failed after a good one.

import { t } from "../../i18n";
import { ApiError } from "../api";
import { errorCode } from "../tests-api";
import { buttonHTML } from "../ui/button";
import { calloutHTML } from "../ui/callout";
import { attrsHTML, esc } from "../ui/dom";
import { emptyStateHTML, loadingText } from "../ui/empty";
import { skeletonHTML } from "../ui/skeleton";

export function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return t("tests.common.error_generic");
}

const SHAPES: Record<"cards" | "rows" | "case", () => string> = {
  cards: () =>
    Array.from({ length: 3 }, () =>
      skeletonHTML({ shape: "block", tag: "div", cls: "tp-sk-card" }),
    ).join(""),
  rows: () => skeletonHTML({ lines: 6, tag: "div", cls: "tp-sk-rows" }),
  case: () =>
    skeletonHTML({ lines: 2, tag: "div", cls: "tp-sk-head" }) +
    skeletonHTML({ shape: "block", tag: "div", cls: "tp-sk-band" }) +
    skeletonHTML({ shape: "block", tag: "div", cls: "tp-sk-body" }),
};

// Skeletons for the first load; screen readers hear "Cargando…".
export function loadingHTML(kind: "cards" | "rows" | "case"): string {
  return (
    `<div${attrsHTML({ class: `tp-loading tp-loading-${kind}`, role: "status" })}>` +
    `<span class="visually-hidden">${esc(loadingText())}</span>${SHAPES[kind]()}</div>`
  );
}

// A project id that does not exist (or is not the caller's). The daemon answers 404 with the
// project store's "project.errors.not_found"; older handlers used a "…project_not_found" code.
export function projectMissing(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status === 404 &&
    /(^|\.)project([._]|\.errors\.)not_found$/.test(errorCode(err))
  );
}

// "That project doesn't exist." and the way back to the landing.
export function projectMissingHTML(): string {
  return emptyStateHTML({
    size: "block",
    icon: "alert",
    title: t("tests.common.project_missing"),
    actionHTML: buttonHTML({ label: t("tests.common.back_tests"), href: "/tests/" }),
  });
}

// The first load failed: what failed and a way to try again. The button carries retryAttr. A
// project that does not exist gets a way back instead, since trying again cannot help.
export function loadErrorHTML(err: unknown, retryAttr: string): string {
  if (projectMissing(err)) return projectMissingHTML();
  return emptyStateHTML({
    size: "block",
    tone: "danger",
    icon: "alert",
    title: t("tests.common.load_error"),
    body: errorText(err),
    action: { label: t("tests.common.retry"), icon: "refresh", attrs: { [retryAttr]: "" } },
  });
}

// A refresh failed: the data on screen stays, with this above it.
export function staleHTML(): string {
  return calloutHTML({ tone: "warn", body: t("tests.common.stale"), cls: "tp-stale" });
}
