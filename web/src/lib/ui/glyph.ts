import { dotHTML } from "./badge";
import { attrsHTML, type Attrs } from "./dom";
import { icoSvg, type IconSize } from "./icon";
import { isHexColor } from "./tag";

export type GlyphTone = "quiet" | "neutral" | "ok" | "info" | "special" | "warn" | "danger";

const TONES = new Set<string>(["quiet", "neutral", "ok", "info", "special", "warn", "danger"]);

export interface GlyphLook {
  color?: string;
  tone?: GlyphTone;
  label?: string;
  cls?: string;
}

export function glyphAttrs(look: GlyphLook = {}): Attrs {
  const { tone = "quiet", label, cls } = look;
  const color = look.color && isHexColor(look.color) ? look.color : undefined;
  if (!TONES.has(tone)) throw new Error(`glyph: no tone "${tone}"`); // i18n-ignore a programming error
  return {
    class: ["glyph", color && "glyph-tint", cls].filter(Boolean).join(" "),
    style: color ? `--glyph-color:${color}` : undefined,
    "data-tone": tone === "quiet" ? undefined : tone,
    role: label ? "img" : undefined,
    "aria-label": label,
    title: label,
    "aria-hidden": label ? undefined : "true",
  };
}

export interface GlyphOptions extends GlyphLook {
  icon?: string;
  size?: IconSize;
  live?: boolean;
  attrs?: Attrs;
}

export function glyphHTML(o: GlyphOptions = {}): string {
  if (o.live) {
    const box: Attrs = glyphAttrs({ ...o, cls: ["glyph-live", o.cls].filter(Boolean).join(" ") });
    return `<span${attrsHTML(box)}${attrsHTML(o.attrs)}>${dotHTML("info", { pulse: true })}</span>`;
  }
  const mark = o.icon ? icoSvg(o.icon, { size: o.size }) : `<span class="glyph-dot"></span>`;
  return `<span${attrsHTML(glyphAttrs(o))}${attrsHTML(o.attrs)}>${mark}</span>`;
}
