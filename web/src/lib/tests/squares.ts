import { t } from "../../i18n";
import { chartLegendHTML } from "../ui/chart";
import { outcomePickHTML, outcomeStripHTML } from "../ui/outcome";
import { outcomeLook, squareTone, type Outcome, type SquareKind } from "./outcome";

export interface SquareItem {
  kind: SquareKind;
  tip: string;
}

export function legendLabel(k: SquareKind): string {
  switch (k) {
    case "ok":
      return t("tests.common.legend.ok");
    case "bad":
      return t("tests.common.legend.bad");
    case "warn":
      return t("tests.common.legend.warn");
    case "none":
      return t("tests.common.legend.none");
  }
}

export function squareStripHTML(sq: SquareItem[], o?: { mini?: boolean; label: string }): string {
  return outcomeStripHTML(
    sq.map((s) => ({ tone: squareTone(s.kind), tip: s.tip })),
    { label: o?.label ?? sq.map((s) => s.tip).join("; "), size: o?.mini ? "sm" : "md" },
  );
}

export function squareButtonsHTML(
  sq: Array<{ kind: SquareKind; tip: string; id: string }>,
  selected: string,
): string {
  return outcomePickHTML(
    sq.map((s) => ({
      tone: squareTone(s.kind),
      label: s.tip,
      selected: s.id === selected,
      attrs: { "data-tp-run": s.id },
    })),
    { label: t("tests.common.last_runs") },
  );
}

export function verdictTicksHTML(v: Outcome[]): string {
  const list = v.map((o) => outcomeLook(o).label).join(", ");
  return outcomeStripHTML(
    v.map((o) => ({ tone: outcomeLook(o).tone })),
    {
      size: "xs",
      label: t("tests.common.ticks.aria", { list }),
      title: t("tests.common.ticks.title"),
    },
  );
}

const LEGEND_COLOR: Record<SquareKind, string> = {
  ok: "var(--ok)",
  bad: "var(--danger)",
  warn: "var(--warn)",
  none: "var(--fg-4)",
};

export function legendHTML(kinds: SquareKind[]): string {
  return chartLegendHTML(
    kinds.map((k) => ({
      label: legendLabel(k),
      color: LEGEND_COLOR[k],
      swatch: "square" as const,
    })),
  );
}
