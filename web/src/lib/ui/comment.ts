import { cardClasses } from "./card";
import { attrsHTML, esc, type Attrs } from "./dom";
import { glyphHTML, type GlyphTone } from "./glyph";

export interface CommentLook {
  boxed?: boolean;
  waiting?: boolean;
  cls?: string;
}

export function commentClasses(look: CommentLook = {}): string {
  const { boxed = false, waiting = false, cls } = look;
  if (waiting && !boxed) throw new Error("comment: only a boxed comment waits for an answer"); // i18n-ignore a programming error
  const own = ["comment", boxed && "comment-boxed", cls].filter(Boolean).join(" ");
  return boxed ? cardClasses({ waiting, cls: own }) : own;
}

export function commentTag(boxed?: boolean): "article" | "div" {
  return boxed ? "article" : "div";
}

export function commentAttrs(o: Pick<CommentOptions, "boxed" | "label">): Attrs {
  if (o.boxed && !o.label) throw new Error("comment: a boxed comment needs a label"); // i18n-ignore a programming error
  return o.boxed ? { tabindex: "-1", "aria-label": o.label } : {};
}

export function commentBodyClasses(clipped = false): string {
  return clipped ? "comment-body comment-body-clipped" : "comment-body";
}

export interface CommentTime {
  iso: string;
  text: string;
  title?: string;
}

export interface CommentOptions extends CommentLook {
  author: string;
  avatarHTML?: string;
  tagsHTML?: string;
  where?: string;
  time?: CommentTime;
  menuHTML?: string;
  bodyHTML?: string;
  bodyId?: string;
  clipped?: boolean;
  afterHTML?: string;
  repliesHTML?: string;
  label?: string;
  id?: string;
  attrs?: Attrs;
}

export function commentTimeHTML(at: CommentTime): string {
  return `<time${attrsHTML({ class: "comment-time", datetime: at.iso, title: at.title })}>${esc(at.text)}</time>`;
}

export function commentRepliesHTML(html: string): string {
  return `<div class="comment-replies">${html}</div>`;
}

export function commentHTML(o: CommentOptions): string {
  const tag = commentTag(o.boxed);
  const own: Attrs = { id: o.id, class: commentClasses(o), ...commentAttrs(o) };
  return (
    `<${tag}${attrsHTML(own)}${attrsHTML(o.attrs)}><div class="comment-head">` +
    `<div class="comment-by">${o.avatarHTML ?? ""}<span class="comment-author">${esc(o.author)}</span>${o.tagsHTML ?? ""}` +
    (o.where ? `<span class="comment-where">${esc(o.where)}</span>` : "") +
    (o.time ? commentTimeHTML(o.time) : "") +
    `</div>${o.menuHTML ?? ""}</div>` +
    (o.bodyHTML
      ? `<div${attrsHTML({ id: o.bodyId, class: commentBodyClasses(o.clipped) })}>${o.bodyHTML}</div>`
      : "") +
    (o.afterHTML ?? "") +
    (o.repliesHTML === undefined ? "" : commentRepliesHTML(o.repliesHTML)) +
    `</${tag}>`
  );
}

export interface CommentNoteOptions {
  icon?: string;
  tone?: GlyphTone;
  html: string;
  timeHTML?: string;
  id?: string;
  attrs?: Attrs;
}

export function commentNoteHTML(o: CommentNoteOptions): string {
  const own: Attrs = { id: o.id, class: "comment-note", role: "note" };
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${glyphHTML({ icon: o.icon ?? "info", tone: o.tone, size: "sm" })}` +
    `<div class="comment-note-text">${o.html}</div>${o.timeHTML ?? ""}</div>`
  );
}

export function typingHTML(o: { avatarHTML?: string; html: string; attrs?: Attrs }): string {
  return (
    `<div${attrsHTML({ class: "typing" })}${attrsHTML(o.attrs)}>${o.avatarHTML ?? ""}<span>${o.html}</span>` +
    `<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>`
  );
}
