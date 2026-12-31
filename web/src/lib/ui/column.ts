import { t } from "../../i18n";
import { dotHTML } from "./badge";
import { buttonHTML, type IconButtonOptions } from "./button";
import { countHTML } from "./count";
import { attrsHTML, esc, type Attrs } from "./dom";
import { isHexColor } from "./tag";

export type ColumnFlag =
  | "collapsed"
  | "editing"
  | "over"
  | "barred"
  | "received"
  | "dragging"
  | "picked"
  | "warned"
  | "ghost"
  | "draft";

const FLAGS = new Set<string>([
  "collapsed",
  "editing",
  "over",
  "barred",
  "received",
  "dragging",
  "picked",
  "warned",
  "ghost",
  "draft",
]);

export function columnFlagClass(flag: ColumnFlag): string {
  if (!FLAGS.has(flag)) throw new Error(`column: no flag "${flag}"`); // i18n-ignore a programming error
  return `col-${flag}`;
}

export function setColumnFlag(el: Element, flag: ColumnFlag, on: boolean): void {
  el.classList.toggle(columnFlagClass(flag), on);
}

export function hasColumnFlag(el: Element, flag: ColumnFlag): boolean {
  return el.classList.contains(columnFlagClass(flag));
}

export function columnClasses(flags: ColumnFlag[] = [], cls?: string): string {
  return ["col", ...flags.map(columnFlagClass), cls].filter(Boolean).join(" ");
}

export type ColumnsLayout = "scroll" | "grid";

const LAYOUTS = new Set<string>(["scroll", "grid"]);

export function columnsClasses(layout: ColumnsLayout = "scroll", cls?: string): string {
  if (!LAYOUTS.has(layout)) throw new Error(`column: no layout "${layout}"`); // i18n-ignore a programming error
  return ["cols", layout === "grid" && "cols-grid", cls].filter(Boolean).join(" ");
}

export interface ColumnMode {
  canEdit?: boolean;
  editing?: boolean;
}

export interface ColumnOptions extends ColumnMode {
  label: string;
  color?: string;
  count?: number | string;
  fold?: boolean;
  scroll?: boolean;
  resize?: { label: string; title?: string };
  bodyHTML?: string;
  flags?: ColumnFlag[];
  id?: string;
  cls?: string;
  attrs?: Attrs;
}

export function columnAttrs(
  o: Pick<ColumnOptions, "color" | "flags" | "editing" | "id" | "cls">,
): Attrs {
  const flags = o.flags ?? [];
  return {
    id: o.id,
    class: columnClasses(o.editing ? [...flags, "editing"] : flags, o.cls),
    style: o.color && isHexColor(o.color) ? `--col-color:${o.color}` : undefined,
  };
}

export function columnDot(): Attrs {
  return { style: "--dot-color:var(--col-color,var(--fg-4))" };
}

export function columnBodyClasses(scroll = false): string {
  return scroll ? "col-body col-body-scroll" : "col-body";
}

export function columnGrip(o: ColumnOptions): IconButtonOptions {
  return {
    iconOnly: true,
    icon: "grip",
    label: t("lib.board_editor.head.move", { column: o.label }),
    variant: "ghost",
    cls: "col-grip",
    attrs: { "data-col-grip": "", hidden: !(o.canEdit && o.editing) },
  };
}

export function columnFold(o: ColumnOptions): IconButtonOptions {
  return {
    iconOnly: true,
    icon: "chevron-left",
    label: t("lib.board.columns.fold", { column: o.label }),
    title: t("lib.board.columns.fold_hint"),
    variant: "ghost",
    cls: "col-fold",
    attrs: { "data-col-fold": "", hidden: !!o.editing },
  };
}

export function columnMenu(o: ColumnOptions): IconButtonOptions {
  return {
    iconOnly: true,
    icon: "more",
    label: t("lib.board_editor.head.options", { column: o.label }),
    title: t("lib.board_editor.head.options_title"),
    variant: "ghost",
    cls: "col-menu-btn",
    attrs: {
      "data-col-menu": "",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      hidden: !o.canEdit,
    },
  };
}

export function columnResizer(resize: { label: string; title?: string }): Attrs {
  return {
    class: "col-resizer",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": resize.label,
    title: resize.title,
  };
}

export function columnHTML(o: ColumnOptions): string {
  const count = o.count === undefined ? "" : countHTML(o.count, { cls: "col-count" });
  const dot = dotHTML("neutral", { attrs: columnDot() });
  const tools = `<span class="col-tools">${o.fold ? buttonHTML(columnFold(o)) : ""}${buttonHTML(columnMenu(o))}</span>`;
  const strip = o.fold
    ? `<button type="button" class="col-strip" data-col-unfold hidden>${dot}<span class="col-strip-name">${esc(o.label)}</span>${countHTML(0, { cls: "col-strip-count" })}</button>`
    : "";
  const resizer = o.resize ? `<div${attrsHTML(columnResizer(o.resize))}></div>` : "";
  return (
    `<div${attrsHTML(columnAttrs(o))}${attrsHTML(o.attrs)}>` +
    `<div class="col-head">${buttonHTML(columnGrip(o))}${dot}<span class="col-title">${esc(o.label)}</span>${count}${tools}</div>` +
    `<div class="${columnBodyClasses(o.scroll)}">${o.bodyHTML ?? ""}</div>${strip}${resizer}</div>`
  );
}

export function columnEl(o: ColumnOptions): HTMLElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = columnHTML(o);
  return tpl.content.firstElementChild as HTMLElement;
}

export function setColumnMode(col: Element, mode: ColumnMode): void {
  const editing = !!mode.canEdit && !!mode.editing;
  setColumnFlag(col, "editing", editing);
  const show = (sel: string, on: boolean) => {
    const btn = col.querySelector<HTMLElement>(sel);
    if (btn) btn.hidden = !on;
  };
  show("[data-col-grip]", editing);
  show("[data-col-menu]", !!mode.canEdit);
  show("[data-col-fold]", !editing);
}

export function setColumnWidth(col: HTMLElement, width: number | null): void {
  col.classList.toggle("col-sized", width !== null);
  if (width === null) col.style.removeProperty("--col-w");
  else col.style.setProperty("--col-w", `${width}px`);
}

export type ColumnGesture = "resize" | "drag";

export function setColumnGesture(gesture: ColumnGesture | null): void {
  document.body.classList.toggle("cols-resizing", gesture === "resize");
  document.body.classList.toggle("cols-dragging", gesture === "drag");
}
