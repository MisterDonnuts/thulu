import { attrsHTML, esc, type Attrs } from "./dom";

export type TokenSize = "md" | "sm";

const SIZES = new Set<string>(["md", "sm"]);

export interface TokenLook {
  size?: TokenSize;
  changed?: boolean;
  cls?: string;
}

export function tokenClasses(look: TokenLook = {}): string {
  const { size = "md", changed = false, cls } = look;
  if (!SIZES.has(size)) throw new Error(`token: no size "${size}"`); // i18n-ignore a programming error
  return ["token", changed && "token-changed", size === "sm" && "token-sm", cls]
    .filter(Boolean)
    .join(" ");
}

export interface TokenOptions extends TokenLook {
  label: string;
  changedTitle?: string;
  open?: boolean;
  disabled?: boolean;
  flips?: boolean;
  id?: string;
  attrs?: Attrs;
  menuHTML?: string;
}

export function tokenLineHTML(html: string, o: { cls?: string; attrs?: Attrs } = {}): string {
  const own: Attrs = { class: ["token-line", o.cls].filter(Boolean).join(" ") };
  return `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${html}</div>`;
}

export function tokenHTML(o: TokenOptions): string {
  if (o.changedTitle && !o.changed) {
    throw new Error("token: changedTitle is for a changed token"); // i18n-ignore a programming error
  }
  const own: Attrs = {
    id: o.id,
    type: "button",
    class: tokenClasses(o),
    "aria-haspopup": o.flips ? undefined : "menu",
    "aria-expanded": o.flips ? undefined : o.open ? "true" : "false",
    title: o.changed ? o.changedTitle : undefined,
    disabled: o.disabled,
  };
  return `<span class="token-wrap"><button${attrsHTML(own)}${attrsHTML(o.attrs)}>${esc(o.label)}</button>${o.menuHTML ?? ""}</span>`;
}
