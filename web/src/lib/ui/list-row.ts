import { buttonHTML, type ButtonOptions } from "./button";
import { attrsHTML, esc, type Attrs } from "./dom";
import { glyphHTML } from "./glyph";
import { icoSvg } from "./icon";

export type ListRowTag = "div" | "li" | "a" | "button";

export type ListRowSize = "md" | "sm" | "xs";

const SIZES = new Set<string>(["md", "sm", "xs"]);

export type ListRowClamp = 1 | 2;

const CLAMPS = new Set<number>([1, 2]);

export type ListRowChange = "added" | "removed";

const CHANGES = new Set<string>(["added", "removed"]);

export interface ListRowLook {
  size?: ListRowSize;
  wrap?: boolean | "all";
  clamp?: ListRowClamp;
  inline?: boolean;
  boxed?: boolean;
  flush?: boolean;
  reveal?: boolean;
  opens?: boolean;
  dim?: boolean;
  cells?: boolean;
  change?: ListRowChange;
  cls?: string;
}

export function listRowClasses(look: ListRowLook = {}): string {
  const {
    size = "md",
    wrap = false,
    clamp,
    inline = false,
    boxed = false,
    flush = false,
    reveal = false,
    opens = false,
    dim = false,
    cells = false,
    change,
    cls,
  } = look;
  if (!SIZES.has(size)) throw new Error(`list-row: no size "${size}"`); // i18n-ignore a programming error
  if (clamp !== undefined && !CLAMPS.has(clamp)) {
    throw new Error(`list-row: no clamp "${String(clamp)}"`); // i18n-ignore a programming error
  }
  if (change && !CHANGES.has(change)) throw new Error(`list-row: no change "${change}"`); // i18n-ignore a programming error
  if (inline && clamp !== undefined) {
    throw new Error("list-row: an inline meta is one line, it takes no clamp"); // i18n-ignore a programming error
  }
  if (flush && boxed) throw new Error("list-row: a boxed row keeps its padding"); // i18n-ignore a programming error
  return [
    "row",
    size !== "md" && `row-${size}`,
    wrap && "row-wrap",
    wrap === "all" && "row-wrap-all",
    clamp && `row-clamp-${clamp}`,
    inline && "row-inline",
    boxed && "row-boxed",
    flush && "row-flush",
    reveal && "row-reveal",
    opens && "row-opens",
    dim && "row-dim",
    cells && "row-cells",
    change && `row-${change}`,
    cls,
  ]
    .filter(Boolean)
    .join(" ");
}

export interface ListRowState {
  as?: ListRowTag;
  href?: string;
  current?: boolean | "page";
  expanded?: boolean;
  hasActions?: boolean;
}

export function listRowTag(s: Pick<ListRowState, "as" | "href">): ListRowTag {
  return s.as ?? (s.href ? "a" : "div");
}

export function listRowAttrs(s: ListRowState): Attrs {
  const tag = listRowTag(s);
  if (tag === "a" && !s.href) throw new Error("list-row: a link row needs href"); // i18n-ignore a programming error
  if (tag !== "a" && s.href) throw new Error(`list-row: href on a ${tag} row`); // i18n-ignore a programming error
  if (s.expanded !== undefined && tag !== "button") {
    throw new Error("list-row: only a button row opens a detail"); // i18n-ignore a programming error
  }
  if (s.hasActions && (tag === "a" || tag === "button")) {
    throw new Error(`list-row: actions inside a ${tag} row`); // i18n-ignore a programming error
  }
  return {
    href: s.href,
    type: tag === "button" ? "button" : undefined,
    "aria-current": s.current === true ? "true" : s.current === "page" ? "page" : undefined,
    "aria-expanded": s.expanded === undefined ? undefined : String(s.expanded),
  };
}

export function listRowCaretHTML(): string {
  return `<span class="row-caret">${icoSvg("chevron-right", { size: "sm" })}</span>`;
}

export function rowGripHTML(o: { title?: string; attrs?: Attrs } = {}): string {
  const own: Attrs = { class: "row-grip", title: o.title, "aria-hidden": "true" };
  return `<span${attrsHTML(own)}${attrsHTML(o.attrs)}>${o.title ? icoSvg("grip") : ""}</span>`;
}

export type RowDrag = "moving" | "before" | "after";

export function setRowDrag(row: HTMLElement, state: RowDrag | null): void {
  if (state) row.dataset.drag = state;
  else delete row.dataset.drag;
}

export function listRowTitleClasses(mono = false): string {
  return mono ? "row-title row-title-mono" : "row-title";
}

export function listRowTitleTag(s: {
  href?: string;
  action?: boolean;
  row: ListRowTag;
}): "a" | "button" | "span" {
  if (!s.action) return s.href ? "a" : "span";
  if (s.href) throw new Error("list-row: a title is a link or a button, not both"); // i18n-ignore a programming error
  if (s.row === "a" || s.row === "button") {
    throw new Error(`list-row: a title button inside a ${s.row} row`); // i18n-ignore a programming error
  }
  return "button";
}

export interface ListRowOptions extends ListRowLook, ListRowState {
  title?: string;
  titleHTML?: string;
  titleHref?: string;
  titleAction?: boolean;
  titleAttrs?: Attrs;
  mono?: boolean;
  badgesHTML?: string;
  meta?: string;
  metaHTML?: string;
  tagsHTML?: string;
  leadHTML?: string;
  aside?: string;
  asideHTML?: string;
  actions?: ButtonOptions[];
  actionsHTML?: string;
  id?: string;
  attrs?: Attrs;
}

export function listRowActionsHTML(actions: ButtonOptions[] = []): string {
  return actions.map((a) => buttonHTML({ ...a, size: "sm" })).join("");
}

export function listRowHTML(o: ListRowOptions): string {
  if (o.title === undefined && o.titleHTML === undefined) {
    throw new Error("list-row: a row needs a title"); // i18n-ignore a programming error
  }
  const actions = listRowActionsHTML(o.actions) + (o.actionsHTML ?? "");
  const tag = listRowTag(o);
  const own: Attrs = {
    id: o.id,
    class: listRowClasses(o),
    ...listRowAttrs({ ...o, hasActions: actions !== "" }),
  };
  const titleInner = o.titleHTML ?? esc(o.title);
  const titleTag = listRowTitleTag({ href: o.titleHref, action: o.titleAction, row: tag });
  const titleOwn: Attrs = {
    class: listRowTitleClasses(o.mono),
    href: o.titleHref,
    type: titleTag === "button" ? "button" : undefined,
  };
  const title = `<${titleTag}${attrsHTML(titleOwn)}${attrsHTML(o.titleAttrs)}>${titleInner}</${titleTag}>`;
  const meta = o.metaHTML ?? (o.meta ? esc(o.meta) : "");
  const aside = o.asideHTML ?? (o.aside ? esc(o.aside) : "");
  return (
    `<${tag}${attrsHTML(own)}${attrsHTML(o.attrs)}>` +
    (o.expanded !== undefined ? listRowCaretHTML() : "") +
    (o.leadHTML ? `<span class="row-lead">${o.leadHTML}</span>` : "") +
    `<span class="row-main"><span class="row-top">${title}${o.badgesHTML ?? ""}</span>` +
    (meta ? `<span class="row-meta">${meta}</span>` : "") +
    (o.tagsHTML ? `<span class="row-tags">${o.tagsHTML}</span>` : "") +
    `</span>` +
    (aside ? `<span class="row-aside">${aside}</span>` : "") +
    (actions ? `<span class="row-actions">${actions}</span>` : "") +
    `</${tag}>`
  );
}

export function listRowsHTML(
  rows: ListRowOptions[],
  opts: { as?: "div" | "ul"; id?: string; cls?: string; attrs?: Attrs } = {},
): string {
  const tag = opts.as ?? "div";
  const own: Attrs = { id: opts.id, class: ["row-list", opts.cls].filter(Boolean).join(" ") };
  const items = rows.map((r) => listRowHTML(tag === "ul" && !r.as ? { ...r, as: "li" } : r));
  return `<${tag}${attrsHTML(own)}${attrsHTML(opts.attrs)}>${items.join("")}</${tag}>`;
}

export function rowCheckHTML(
  checkHTML: string,
  rowHTML: string,
  opts: { cls?: string; attrs?: Attrs } = {},
): string {
  const own: Attrs = { class: ["row-check", opts.cls].filter(Boolean).join(" ") };
  return `<div${attrsHTML(own)}${attrsHTML(opts.attrs)}>${checkHTML}${rowHTML}</div>`;
}

export type RowGroupEdge = "ok" | "info" | "warn" | "danger" | "special";

const EDGES = new Set<string>(["ok", "info", "warn", "danger", "special"]);

export interface RowGroupBoxedLook {
  edge?: boolean | RowGroupEdge;
  cls?: string;
}

export function rowGroupBoxedClasses(look: RowGroupBoxedLook = {}): string {
  return ["row-group-boxed", look.edge && "row-group-boxed-edge", look.cls]
    .filter(Boolean)
    .join(" ");
}

export function rowGroupEdge(edge: RowGroupBoxedLook["edge"]): RowGroupEdge | undefined {
  if (typeof edge !== "string") return undefined;
  if (!EDGES.has(edge)) throw new Error(`list-row: no edge "${edge}"`); // i18n-ignore a programming error
  return edge;
}

export function rowGroupBoxedHTML(
  innerHTML: string,
  opts: RowGroupBoxedLook & { id?: string; attrs?: Attrs } = {},
): string {
  const own: Attrs = {
    id: opts.id,
    class: rowGroupBoxedClasses(opts),
    "data-edge": rowGroupEdge(opts.edge),
  };
  return `<div${attrsHTML(own)}${attrsHTML(opts.attrs)}>${innerHTML}</div>`;
}

export type GroupHeadLevel = 2 | 3 | 4;

export interface GroupHeadLook {
  band?: boolean;
  toggle?: boolean;
  cls?: string;
}

export function groupHeadClasses(look: GroupHeadLook = {}): string {
  return [
    "group-head",
    look.band && "group-head-band",
    look.toggle && "group-head-toggle",
    look.cls,
  ]
    .filter(Boolean)
    .join(" ");
}

const HEADINGS = new Map<number, "h2" | "h3" | "h4">([
  [2, "h2"],
  [3, "h3"],
  [4, "h4"],
]);

export function groupHeadTitleTag(level?: GroupHeadLevel): "span" | "h2" | "h3" | "h4" {
  if (level === undefined) return "span";
  const tag = HEADINGS.get(level);
  if (!tag) throw new Error(`group-head: no heading level ${String(level)}`); // i18n-ignore a programming error
  return tag;
}

export function groupHeadToggleAttrs(o: {
  href?: string;
  level?: GroupHeadLevel;
  extra?: boolean;
  expanded?: boolean;
}): Attrs {
  if (o.href || o.level || o.extra) {
    throw new Error("group-head: a head that folds holds no link, heading or control"); // i18n-ignore a programming error
  }
  return { type: "button", "aria-expanded": String(o.expanded === true) };
}

export interface GroupHeadOptions extends Omit<GroupHeadLook, "toggle"> {
  title: string;
  href?: string;
  kicker?: string;
  icon?: string;
  dot?: string;
  meta?: string;
  extraHTML?: string;
  level?: GroupHeadLevel;
  as?: "div" | "tr" | "button";
  cols?: number;
  expanded?: boolean;
  id?: string;
  attrs?: Attrs;
}

function groupHeadNameHTML(title: string, href: string | undefined): string {
  return href ? `<a class="group-head-link" href="${esc(href)}">${esc(title)}</a>` : esc(title);
}

export function groupHeadHTML(o: GroupHeadOptions): string {
  const as = o.as ?? "div";
  const tag = groupHeadTitleTag(o.level);
  const kicker = o.kicker ? `<span class="group-head-kicker">${esc(o.kicker)}</span>` : "";
  const inner =
    (as === "button" ? icoSvg("chevron-right", { size: "sm", cls: "group-head-caret" }) : "") +
    (o.icon ? icoSvg(o.icon) : "") +
    (o.dot !== undefined ? glyphHTML({ size: "sm", color: o.dot }) : "") +
    `<${tag} class="group-head-title">${kicker}${groupHeadNameHTML(o.title, o.href)}</${tag}>` +
    (o.meta ? `<span class="group-head-meta">${esc(o.meta)}</span>` : "") +
    (o.extraHTML ? `<span class="group-head-extra">${o.extraHTML}</span>` : "");
  const cls = groupHeadClasses({ ...o, toggle: as === "button" });
  if (as === "tr") {
    const own: Attrs = { id: o.id, class: "group-head-row" };
    return `<tr${attrsHTML(own)}${attrsHTML(o.attrs)}><th${attrsHTML({ colspan: o.cols })}><div class="${cls}">${inner}</div></th></tr>`;
  }
  const own: Attrs = {
    id: o.id,
    class: cls,
    ...(as === "button" ? groupHeadToggleAttrs({ ...o, extra: Boolean(o.extraHTML) }) : undefined),
  };
  return `<${as}${attrsHTML(own)}${attrsHTML(o.attrs)}>${inner}</${as}>`;
}
