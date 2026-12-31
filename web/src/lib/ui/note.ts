import { attrsHTML, esc, type Attrs } from "./dom";

export type NoteSize = "sm" | "xs";
export type NoteTone = "quiet" | "neutral" | "ok" | "warn" | "danger";
export type NoteTag = "p" | "span" | "div" | "li" | "h3" | "h4";

const SIZES = new Set<string>(["sm", "xs"]);
const TONES = new Set<string>(["quiet", "neutral", "ok", "warn", "danger"]);
const TAGS = new Set<string>(["p", "span", "div", "li", "h3", "h4"]);

export interface NoteLook {
  size?: NoteSize;
  tone?: NoteTone;
  mono?: boolean;
  strong?: boolean;
  clamp?: boolean;
  links?: "accent" | "inherit";
  cls?: string;
}

export function noteTag(tag: NoteTag = "p"): NoteTag {
  if (!TAGS.has(tag)) throw new Error(`note: no tag "${tag}"`); // i18n-ignore a programming error
  return tag;
}

export function noteAttrs(look: NoteLook = {}): Attrs {
  const { size = "sm", tone = "quiet", mono, strong, clamp, links, cls } = look;
  if (!SIZES.has(size)) throw new Error(`note: no size "${size}"`); // i18n-ignore a programming error
  if (!TONES.has(tone)) throw new Error(`note: no tone "${tone}"`); // i18n-ignore a programming error
  return {
    class: [
      "note",
      size === "xs" && "note-xs",
      mono && "note-mono",
      strong && "note-strong",
      clamp && "note-clamp",
      links === "inherit" && "note-links-inherit",
      cls,
    ]
      .filter(Boolean)
      .join(" "),
    "data-tone": tone === "quiet" ? undefined : tone,
  };
}

export function setNoteTone(el: HTMLElement, tone: NoteTone): void {
  if (!TONES.has(tone)) throw new Error(`note: no tone "${tone}"`); // i18n-ignore a programming error
  if (tone === "quiet") delete el.dataset.tone;
  else el.dataset.tone = tone;
}

export interface NoteOptions extends NoteLook {
  text?: string;
  html?: string;
  tag?: NoteTag;
  id?: string;
  attrs?: Attrs;
}

export function noteHTML(o: NoteOptions = {}): string {
  const tag = noteTag(o.tag);
  const own: Attrs = { id: o.id, ...noteAttrs(o) };
  return `<${tag}${attrsHTML(own)}${attrsHTML(o.attrs)}>${o.html ?? esc(o.text)}</${tag}>`;
}
