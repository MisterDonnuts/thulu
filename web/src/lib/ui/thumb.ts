import { attrsHTML, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type ThumbSize = "sm" | "md";

const SIZES = new Set<string>(["sm", "md"]);

export interface ThumbLook {
  size?: ThumbSize;
  cls?: string;
}

export function thumbClasses(look: ThumbLook = {}): string {
  const { size = "md", cls } = look;
  if (!SIZES.has(size)) throw new Error(`thumb: no size "${size}"`); // i18n-ignore a programming error
  return ["thumb", size === "sm" && "thumb-sm", cls].filter(Boolean).join(" ");
}

export interface ThumbOptions extends ThumbLook {
  src: string;
  video?: boolean;
  label: string;
  href?: string;
  title?: string;
  id?: string;
  attrs?: Attrs;
}

export function thumbAttrs(o: ThumbOptions): Attrs {
  return {
    id: o.id,
    type: o.href === undefined ? "button" : undefined,
    href: o.href,
    class: thumbClasses(o),
    title: o.title,
    "aria-label": o.label,
  };
}

export function thumbImageAttrs(src: string): Attrs {
  return { src, alt: "", loading: "lazy", decoding: "async" };
}

export function thumbVideoAttrs(src: string): Attrs {
  return {
    src: `${src}#t=0.1`,
    muted: true,
    preload: "metadata",
    playsinline: true,
    tabindex: "-1",
  };
}

export function thumbHTML(o: ThumbOptions): string {
  const tag = o.href === undefined ? "button" : "a";
  const inner = o.video
    ? `<video${attrsHTML(thumbVideoAttrs(o.src))}></video><span class="thumb-play" aria-hidden="true">${icoSvg("play")}</span>`
    : `<img${attrsHTML(thumbImageAttrs(o.src))}>`;
  return `<${tag}${attrsHTML(thumbAttrs(o))}${attrsHTML(o.attrs)}>${inner}</${tag}>`;
}
