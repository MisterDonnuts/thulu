import { attrsHTML, esc, type Attrs } from "./dom";

export type MetaTag = "p" | "span" | "div";

const TAGS = new Set<string>(["p", "span", "div"]);

export interface MetaPiece {
  text?: string;
  html?: string;
  href?: string;
  mono?: boolean;
  attrs?: Attrs;
}

export type MetaPart = string | MetaPiece;

export type MetaText = string | Omit<MetaPiece, "html">;

export interface MetaLook {
  oneLine?: boolean;
  inline?: boolean;
  inherit?: boolean;
  cls?: string;
}

export function metaLineClasses(look: MetaLook = {}): string {
  return [
    "meta-line",
    look.oneLine && "meta-line-one",
    look.inline && "meta-line-inline",
    look.inherit && "meta-line-inherit",
    look.cls,
  ]
    .filter(Boolean)
    .join(" ");
}

export function metaTag(tag: MetaTag = "p"): MetaTag {
  if (!TAGS.has(tag)) throw new Error(`meta line: no tag "${tag}"`); // i18n-ignore a programming error
  return tag;
}

export function metaPieces(parts: ReadonlyArray<MetaPart | false | null | undefined>): MetaPiece[] {
  return parts
    .filter((p): p is MetaPart => Boolean(p))
    .map((p) => (typeof p === "string" ? { text: p } : p))
    .filter((p) => Boolean(p.text ?? p.html));
}

export function metaPieceClasses(p: Pick<MetaPiece, "mono">): string {
  return p.mono ? "meta-part meta-part-mono" : "meta-part";
}

export interface MetaOptions extends MetaLook {
  tag?: MetaTag;
  id?: string;
  attrs?: Attrs;
}

export function metaLineHTML(
  parts: ReadonlyArray<MetaPart | false | null | undefined>,
  o: MetaOptions = {},
): string {
  const tag = metaTag(o.tag);
  const items = metaPieces(parts).map((p) => {
    const text = p.html ?? esc(p.text);
    const inner = p.href ? `<a href="${esc(p.href)}">${text}</a>` : text;
    return `<span${attrsHTML({ class: metaPieceClasses(p) })}${attrsHTML(p.attrs)}>${inner}</span>`;
  });
  if (!items.length) return "";
  const own: Attrs = { id: o.id, class: metaLineClasses(o) };
  return `<${tag}${attrsHTML(own)}${attrsHTML(o.attrs)}>${items.join("")}</${tag}>`;
}
