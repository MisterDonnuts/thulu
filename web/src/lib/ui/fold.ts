import { countHTML } from "./count";
import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type FoldTone = "neutral" | "muted" | "warn" | "danger";

const TONES = new Set<string>(["neutral", "muted", "warn", "danger"]);

const opened = new Map<string, boolean>();

export function foldIsOpen(key: string, fallback = false): boolean {
  return opened.get(key) ?? fallback;
}

export function setFoldOpen(key: string, open: boolean): void {
  opened.set(key, open);
}

export function forgetFolds(): void {
  opened.clear();
}

export function foldClasses(cls?: string): string {
  return ["fold", cls].filter(Boolean).join(" ");
}

export function foldBodyId(key: string): string {
  return `fold-${key.replace(/[^\w-]/g, "_")}`;
}

export function foldStateAttrs(tone: FoldTone = "neutral"): Attrs {
  if (!TONES.has(tone)) throw new Error(`fold: no tone "${tone}"`); // i18n-ignore a programming error
  return { class: "fold-state", "data-tone": tone === "neutral" ? undefined : tone };
}

export interface FoldOptions {
  key: string;
  title: string;
  titleHTML?: string;
  meta?: string;
  metaHTML?: string;
  state?: string;
  stateHTML?: string;
  tone?: FoldTone;
  actionsHTML?: string;
  bodyHTML: string;
  open?: boolean;
  toggleAttrs?: Attrs;
  cls?: string;
  attrs?: Attrs;
}

export function foldHTML(o: FoldOptions): string {
  const open = foldIsOpen(o.key, o.open);
  const body = foldBodyId(o.key);
  const meta = o.metaHTML ?? (o.meta ? esc(o.meta) : "");
  const state = o.stateHTML ?? (o.state ? esc(o.state) : "");
  const own: Attrs = { class: foldClasses(o.cls), "data-fold": o.key };
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}><div class="fold-head">` +
    `<button${attrsHTML({ type: "button", class: "fold-toggle", "aria-expanded": String(open), "aria-controls": body })}${attrsHTML(o.toggleAttrs)}>` +
    icoSvg("chevron-right", { size: "sm", cls: "fold-caret" }) +
    `<span class="fold-id"><span class="fold-title">${o.titleHTML ?? esc(o.title)}</span>` +
    (meta ? `<span class="fold-meta">${meta}</span>` : "") +
    `</span>` +
    (state ? `<span${attrsHTML(foldStateAttrs(o.tone))}>${state}</span>` : "") +
    `</button>` +
    (o.actionsHTML ? `<span class="fold-actions">${o.actionsHTML}</span>` : "") +
    `</div><div${attrsHTML({ id: body, class: "fold-body", hidden: !open })}>${o.bodyHTML}</div></div>`
  );
}

export function foldListHTML(
  folds: FoldOptions[],
  opts: { id?: string; cls?: string; attrs?: Attrs } = {},
): string {
  const own: Attrs = { id: opts.id, class: ["fold-list", opts.cls].filter(Boolean).join(" ") };
  return `<div${attrsHTML(own)}${attrsHTML(opts.attrs)}>${folds.map(foldHTML).join("")}</div>`;
}

export interface FoldSectionOptions {
  title?: string;
  count?: number;
  bodyHTML: string;
  id?: string;
}

export function foldSectionHTML(o: FoldSectionOptions): string {
  return (
    `<section${attrsHTML({ class: o.title ? "fold-section" : "fold-section fold-section-plain", id: o.id, "aria-label": o.title })}>` +
    (o.title
      ? `<h4 class="fold-section-title">${esc(o.title)}${o.count === undefined ? "" : ` ${countHTML(o.count)}`}</h4>`
      : "") +
    `<div class="fold-section-body">${o.bodyHTML}</div></section>`
  );
}

export const FOLD_EVENT = "fold:toggle";

export interface FoldToggleDetail {
  key: string;
  open: boolean;
}

export function toggleFold(fold: HTMLElement, open?: boolean): void {
  const btn = fold.querySelector<HTMLElement>(".fold-toggle");
  const body = document.getElementById(btn?.getAttribute("aria-controls") ?? "");
  const key = fold.dataset.fold;
  if (!btn || !body || !key) return;
  const next = open ?? btn.getAttribute("aria-expanded") !== "true";
  btn.setAttribute("aria-expanded", String(next));
  body.hidden = !next;
  setFoldOpen(key, next);
  fold.dispatchEvent(
    new CustomEvent<FoldToggleDetail>(FOLD_EVENT, { bubbles: true, detail: { key, open: next } }),
  );
}

export function bindFolds(root: Document | HTMLElement = document): void {
  root.addEventListener("click", (ev) => {
    const btn = (ev.target as Element).closest<HTMLElement>(".fold-toggle");
    const fold = btn?.closest<HTMLElement>("[data-fold]");
    if (fold) toggleFold(fold);
  });
}
