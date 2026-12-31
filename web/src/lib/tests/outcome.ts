import { t } from "../../i18n";
import { outcomeMarkHTML, type ResultTone } from "../ui/outcome";

export type Outcome = "pass" | "fail" | "blocked" | "flaky" | "not_run";
export type SquareKind = "ok" | "bad" | "warn" | "none";
export type OutcomeTone = "ok" | "danger" | "warn" | "muted";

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

export function outcomeIconHTML(o: Outcome | null, size: "md" | "lg" = "md"): string {
  const look = outcomeLook(o);
  const flaky = look.icon === FLAKY_GLYPH;
  return outcomeMarkHTML({
    tone: look.tone,
    icon: flaky ? undefined : look.icon,
    glyph: flaky ? FLAKY_GLYPH : undefined,
    size,
    label: look.label,
  });
}

const SQUARE_TONE: Record<SquareKind, ResultTone> = {
  ok: "ok",
  bad: "danger",
  warn: "warn",
  none: "muted",
};

export function squareTone(k: string): ResultTone {
  return Object.hasOwn(SQUARE_TONE, k) ? SQUARE_TONE[k as SquareKind] : "muted";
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
