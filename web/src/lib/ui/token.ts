// A sentence token: a word inside running text that opens a menu of choices ("Corre [después de
// cada deploy] en [Staging]"). No Astro twin yet: every token is drawn at runtime.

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
  // The value before an unsaved change ("Antes: después de cada deploy"); only with changed.
  changedTitle?: string;
  open?: boolean;
  disabled?: boolean;
  id?: string;
  attrs?: Attrs;
  // A non-floating menu hangs from the wrap, right after the button.
  menuHTML?: string;
}

export function tokenHTML(o: TokenOptions): string {
  if (o.changedTitle && !o.changed) {
    throw new Error("token: changedTitle is for a changed token"); // i18n-ignore a programming error
  }
  const own: Attrs = {
    id: o.id,
    type: "button",
    class: tokenClasses(o),
    "aria-haspopup": "menu",
    "aria-expanded": o.open ? "true" : "false",
    title: o.changed ? o.changedTitle : undefined,
    disabled: o.disabled,
  };
  return `<span class="token-wrap"><button${attrsHTML(own)}${attrsHTML(o.attrs)}>${esc(o.label)}</button>${o.menuHTML ?? ""}</span>`;
}
