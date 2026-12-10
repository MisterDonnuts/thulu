// Run squares (one per batch or run, newest on the right), the verdict ticks of "No pasan ahora"
// and the legend that names their colours. Colour never speaks alone: every strip has a name.

import { t } from "../../i18n";
import { attrsHTML, esc } from "../ui/dom";
import { outcomeLook, squareOf, type Outcome, type SquareKind } from "./outcome";

export interface SquareItem {
  kind: SquareKind;
  tip: string;
}

const KINDS = new Set<string>(["ok", "bad", "warn", "none"]);

function kindOf(k: string): SquareKind {
  return KINDS.has(k) ? (k as SquareKind) : "none";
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

// .tp-sqs > i.tp-sq.tp-sq-<kind>; mini = 6×16 px.
export function squareStripHTML(sq: SquareItem[], o?: { mini?: boolean; label: string }): string {
  const label = o?.label ?? sq.map((s) => s.tip).join("; ");
  const cls = ["tp-sqs", o?.mini && "tp-sqs-mini"].filter(Boolean).join(" ");
  const items = sq
    .map(
      (s) =>
        `<i class="tp-sq tp-sq-${kindOf(s.kind)}" title="${esc(s.tip)}" aria-hidden="true"></i>`,
    )
    .join("");
  return `<span${attrsHTML({ class: cls, role: "img", "aria-label": label })}>${items}</span>`;
}

// The case page's run picker: each square is a button; the selected one is pressed.
export function squareButtonsHTML(
  sq: Array<{ kind: SquareKind; tip: string; id: string }>,
  selected: string,
): string {
  const items = sq
    .map((s) => {
      const on = s.id === selected;
      return `<button${attrsHTML({
        type: "button",
        class: `tp-sq tp-sq-${kindOf(s.kind)}${on ? " tp-sq-on" : ""}`,
        "data-tp-run": s.id,
        "aria-label": s.tip,
        title: s.tip,
        "aria-pressed": on ? "true" : "false",
      })}></button>`;
    })
    .join("");
  return `<span class="tp-sqs tp-sqs-buttons" role="group" aria-label="${esc(t("tests.common.last_runs"))}">${items}</span>`;
}

// 6×14 px ticks, newest on the right: "No pasan ahora" in Resumen.
export function verdictTicksHTML(v: Outcome[]): string {
  const title = t("tests.common.ticks.title");
  const list = v.map((o) => outcomeLook(o).label).join(", ");
  const label = t("tests.common.ticks.aria", { list });
  const items = v.map((o) => `<i class="tp-v tp-v-${squareOf(o)}"></i>`).join("");
  return `<span${attrsHTML({ class: "tp-vs", role: "img", "aria-label": label, title })}>${items}</span>`;
}

// "pasó todo · falló algo · bloqueado o inestable · sólo eximidos", as separate items.
export function legendHTML(kinds: SquareKind[]): string {
  const items = kinds
    .map(
      (k) =>
        `<span class="tp-lgd-item"><i class="tp-sq tp-sq-${kindOf(k)}" aria-hidden="true"></i>${esc(legendLabel(k))}</span>`,
    )
    .join("");
  return `<p class="tp-lgd">${items}</p>`;
}
