import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type ResultTone = "ok" | "danger" | "warn" | "muted" | "accent";

const TONES = new Set<string>(["ok", "danger", "warn", "muted", "accent"]);

function toneClass(base: string, tone: ResultTone): string {
  if (!TONES.has(tone)) throw new Error(`outcome: no tone "${tone}"`); // i18n-ignore a programming error
  return `${base}-${tone}`;
}

export type OutcomeMarkSize = "sm" | "md" | "lg";

const MARK_SIZES = new Set<string>(["sm", "md", "lg"]);

export interface OutcomeMarkOptions {
  tone: ResultTone;
  icon?: string;
  glyph?: string;
  size?: OutcomeMarkSize;
  label?: string;
  cls?: string;
  attrs?: Attrs;
}

export function outcomeMarkAttrs(o: OutcomeMarkOptions): Attrs {
  const { size = "md" } = o;
  if (!MARK_SIZES.has(size)) throw new Error(`outcome: no mark size "${size}"`); // i18n-ignore a programming error
  if (!o.icon === !o.glyph) throw new Error("outcome: a mark shows an icon or a glyph"); // i18n-ignore a programming error
  return {
    class: [
      "outcome-mark",
      toneClass("outcome-mark", o.tone),
      size !== "md" && `outcome-mark-${size}`,
      o.cls,
    ]
      .filter(Boolean)
      .join(" "),
    role: o.label ? "img" : undefined,
    "aria-label": o.label,
    "aria-hidden": o.label ? undefined : "true",
  };
}

export function outcomeMarkHTML(o: OutcomeMarkOptions): string {
  const inner = o.icon
    ? icoSvg(o.icon)
    : `<span class="outcome-glyph" aria-hidden="true">${esc(o.glyph)}</span>`;
  return `<span${attrsHTML(outcomeMarkAttrs(o))}${attrsHTML(o.attrs)}>${inner}</span>`;
}

export type OutcomeStripSize = "xs" | "sm" | "md";

const STRIP_SIZES = new Set<string>(["xs", "sm", "md"]);

export interface OutcomeStripLook {
  size?: OutcomeStripSize;
  cls?: string;
}

export function outcomeStripClasses(look: OutcomeStripLook & { pick?: boolean } = {}): string {
  const { size = "md", pick, cls } = look;
  if (!STRIP_SIZES.has(size)) throw new Error(`outcome: no strip size "${size}"`); // i18n-ignore a programming error
  return [
    "outcome-strip",
    size !== "md" && `outcome-strip-${size}`,
    pick && "outcome-strip-pick",
    cls,
  ]
    .filter(Boolean)
    .join(" ");
}

export function outcomeCellClasses(tone: ResultTone): string {
  return `outcome-cell ${toneClass("outcome-cell", tone)}`;
}

export interface OutcomeCell {
  tone: ResultTone;
  tip?: string;
}

export interface OutcomeStripOptions extends OutcomeStripLook {
  label: string;
  title?: string;
  attrs?: Attrs;
}

export function outcomeStripHTML(cells: readonly OutcomeCell[], o: OutcomeStripOptions): string {
  const own: Attrs = {
    class: outcomeStripClasses(o),
    role: "img",
    "aria-label": o.label,
    title: o.title,
  };
  const items = cells
    .map(
      (c) =>
        `<i${attrsHTML({ class: outcomeCellClasses(c.tone), title: c.tip, "aria-hidden": "true" })}></i>`,
    )
    .join("");
  return `<span${attrsHTML(own)}${attrsHTML(o.attrs)}>${items}</span>`;
}

export interface OutcomeChoice {
  tone: ResultTone;
  label: string;
  selected?: boolean;
  attrs?: Attrs;
}

export function outcomeChoiceAttrs(c: OutcomeChoice): Attrs {
  return {
    type: "button",
    class: outcomeCellClasses(c.tone),
    "aria-label": c.label,
    title: c.label,
    "aria-pressed": c.selected ? "true" : "false",
  };
}

export function outcomePickHTML(
  cells: readonly OutcomeChoice[],
  o: OutcomeStripLook & { label: string; attrs?: Attrs },
): string {
  const own: Attrs = {
    class: outcomeStripClasses({ ...o, pick: true }),
    role: "group",
    "aria-label": o.label,
  };
  const items = cells
    .map((c) => `<button${attrsHTML(outcomeChoiceAttrs(c))}${attrsHTML(c.attrs)}></button>`)
    .join("");
  return `<span${attrsHTML(own)}${attrsHTML(o.attrs)}>${items}</span>`;
}
