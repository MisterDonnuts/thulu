// The five results a case shows everywhere in Pruebas, and the square each one draws.

import { t } from "../../i18n";
import { esc } from "../ui/dom";
import { icoSvg } from "../ui/icon";

// Same unions as lib/tests-api.ts.
export type Outcome = "pass" | "fail" | "blocked" | "flaky" | "not_run";
export type SquareKind = "ok" | "bad" | "warn" | "none";
export type OutcomeTone = "ok" | "danger" | "warn" | "muted";

// A sprite icon name, or the "~" glyph for flaky (the sprite has no tilde).
export const FLAKY_GLYPH = "~";

export function outcomeLook(o: Outcome | null): { tone: OutcomeTone; icon: string; label: string } {
  switch (o) {
    case "pass":
      return { tone: "ok", icon: "check", label: t("tests.common.outcome.pass") };
    case "fail":
      return { tone: "danger", icon: "x", label: t("tests.common.outcome.fail") };
    case "blocked":
      return { tone: "warn", icon: "alert", label: t("tests.common.outcome.blocked") };
    case "flaky":
      return { tone: "warn", icon: FLAKY_GLYPH, label: t("tests.common.outcome.flaky") };
    case "not_run":
      return { tone: "muted", icon: "minus", label: t("tests.common.outcome.not_run") };
    case null:
      return { tone: "muted", icon: "minus", label: t("tests.common.outcome.none") };
  }
}

// A run that happened, in a sentence: "hoy 20:11: pasó" (lowercase, past).
export function outcomePast(o: Outcome): string {
  switch (o) {
    case "pass":
      return t("tests.common.outcome_past.pass");
    case "fail":
      return t("tests.common.outcome_past.fail");
    case "blocked":
      return t("tests.common.outcome_past.blocked");
    case "flaky":
      return t("tests.common.outcome_past.flaky");
    case "not_run":
      return t("tests.common.outcome_past.not_run");
  }
}

// .tp-ic is 18 px, .tp-ic-lg 28 px; the circle carries its word as the accessible name.
export function outcomeIconHTML(o: Outcome | null, size: "md" | "lg" = "md"): string {
  const look = outcomeLook(o);
  const cls = ["tp-ic", `tp-ic-${look.tone}`, size === "lg" && "tp-ic-lg"]
    .filter(Boolean)
    .join(" ");
  const glyph =
    look.icon === FLAKY_GLYPH
      ? `<span class="tp-ic-glyph" aria-hidden="true">${FLAKY_GLYPH}</span>`
      : icoSvg(look.icon);
  return `<span class="${cls}" role="img" aria-label="${esc(look.label)}">${glyph}</span>`;
}

export function squareOf(o: Outcome): SquareKind {
  switch (o) {
    case "pass":
      return "ok";
    case "fail":
      return "bad";
    case "blocked":
    case "flaky":
      return "warn";
    case "not_run":
      return "none";
  }
}
