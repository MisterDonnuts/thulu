import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type CalloutTone = "info" | "accent" | "warn" | "danger" | "ok" | "special";

const TONES = new Set<string>(["info", "accent", "warn", "danger", "ok", "special"]);

export type CalloutSize = "md" | "lg";

const SIZES = new Set<string>(["md", "lg"]);

export type CalloutLevel = 2 | 3;

export interface CalloutLook {
  tone?: CalloutTone;
  size?: CalloutSize;
  band?: boolean;
  bare?: boolean;
  wide?: boolean;
  cls?: string;
}

export function calloutClasses(look: CalloutLook = {}): string {
  const { tone = "info", size = "md", band = false, bare = false, wide = false, cls } = look;
  if (!TONES.has(tone)) throw new Error(`callout: no tone "${tone}"`); // i18n-ignore a programming error
  if (!SIZES.has(size)) throw new Error(`callout: no size "${size}"`); // i18n-ignore a programming error
  if (size === "lg" && (band || bare)) throw new Error("callout: a large one is a box"); // i18n-ignore a programming error
  if (wide && size !== "lg") throw new Error("callout: only a large one is wide"); // i18n-ignore a programming error
  if (band && bare) throw new Error("callout: a band or bare, not both"); // i18n-ignore a programming error
  return [
    "callout",
    `callout-${tone}`,
    size === "lg" && "callout-lg",
    wide && "callout-wide",
    band && "callout-band",
    bare && "callout-bare",
    cls,
  ]
    .filter(Boolean)
    .join(" ");
}

const LEVEL_TAGS = new Map<number, "h2" | "h3">([
  [2, "h2"],
  [3, "h3"],
]);

export function calloutTitleTag(level?: CalloutLevel): "p" | "h2" | "h3" {
  if (level === undefined) return "p";
  const tag = LEVEL_TAGS.get(level);
  if (!tag) throw new Error(`callout: no level "${level}"`); // i18n-ignore a programming error
  return tag;
}

export function checkBare(o: {
  icon?: unknown;
  title?: unknown;
  detail?: unknown;
  actions?: unknown;
  form?: unknown;
}): void {
  if (o.icon || o.title || o.detail || o.actions || o.form)
    throw new Error("callout: a bare callout holds its text only"); // i18n-ignore a programming error
}

export interface CalloutDetail {
  summary: string;
  text: string;
}

export interface CalloutOptions extends CalloutLook {
  icon?: string;
  markHTML?: string;
  title?: string;
  level?: CalloutLevel;
  metaHTML?: string;
  body?: string;
  bodyHTML?: string;
  detail?: CalloutDetail;
  actionsHTML?: string;
  formHTML?: string;
  id?: string;
  attrs?: Attrs;
}

export function calloutDetailHTML(d: CalloutDetail): string {
  return `<details class="callout-detail"><summary>${esc(d.summary)}</summary><pre>${esc(d.text)}</pre></details>`;
}

export function calloutHTML(o: CalloutOptions): string {
  const own: Attrs = { id: o.id, class: calloutClasses(o) };
  if (o.bare) {
    checkBare({
      icon: o.icon,
      title: o.title,
      detail: o.detail,
      actions: o.actionsHTML,
      form: o.formHTML,
    });
    const text = o.body !== undefined ? esc(o.body) : (o.bodyHTML ?? "");
    return `<p${attrsHTML(own)}${attrsHTML(o.attrs)}>${text}</p>`;
  }
  const glyph = o.markHTML ?? (o.icon ? icoSvg(o.icon, { cls: "callout-ico" }) : "");
  const tag = calloutTitleTag(o.level);
  const heading = o.title ? `<${tag} class="callout-title">${esc(o.title)}</${tag}>` : "";
  const title = o.metaHTML ? `<div class="callout-head">${heading}${o.metaHTML}</div>` : heading;
  const text = o.body !== undefined ? esc(o.body) : o.bodyHTML;
  const body = text ? `<div class="callout-text">${text}</div>` : "";
  const detail = o.detail ? calloutDetailHTML(o.detail) : "";
  const actions = o.actionsHTML ? `<div class="callout-actions">${o.actionsHTML}</div>` : "";
  const form = o.formHTML ? `<div class="callout-form">${o.formHTML}</div>` : "";
  return `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${glyph}<div class="callout-body">${title}${body}${detail}${o.size === "lg" ? actions : ""}</div>${o.size === "lg" ? "" : actions}${form}</div>`;
}

export function calloutEl(o: CalloutOptions): HTMLDivElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = calloutHTML(o);
  return tpl.content.firstElementChild as HTMLDivElement;
}
