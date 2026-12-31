import { buttonHTML, type IconButtonOptions } from "./button";
import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";
import { skeletonHTML } from "./skeleton";

export interface FileCardLook {
  open?: boolean;
  done?: boolean;
  cls?: string;
}

export function fileCardClasses(look: FileCardLook = {}): string {
  return ["file-card", look.open && "file-card-open", look.done && "file-card-done", look.cls]
    .filter(Boolean)
    .join(" ");
}

export function filePathParts(path: string): { dir: string; base: string } {
  const i = path.lastIndexOf("/") + 1;
  return { dir: path.slice(0, i), base: path.slice(i) };
}

export interface FileCardToggle {
  label: string;
  attrs?: Attrs;
}

export function fileCardToggle(toggle: FileCardToggle, open = false): IconButtonOptions {
  return {
    iconOnly: true,
    icon: "chevron-right",
    label: toggle.label,
    variant: "ghost",
    size: "xs",
    cls: "file-card-toggle",
    attrs: { "aria-expanded": String(open), ...toggle.attrs },
  };
}

export type FileCardNoteTone = "quiet" | "warn";

const NOTE_TONES = new Set<string>(["quiet", "warn"]);

export function fileCardToneAttr(tone: FileCardNoteTone = "quiet"): string | undefined {
  if (!NOTE_TONES.has(tone)) throw new Error(`file-card: no tone "${tone}"`); // i18n-ignore a programming error
  return tone === "quiet" ? undefined : tone;
}

export interface FileCardOptions extends FileCardLook {
  path: string;
  toggle: FileCardToggle;
  tagsHTML?: string;
  asideHTML?: string;
  note?: string;
  noteTone?: FileCardNoteTone;
  noteActionHTML?: string;
  bodyHTML?: string;
  bodyAttrs?: Attrs;
  id?: string;
  attrs?: Attrs;
}

export function fileCardHTML(o: FileCardOptions): string {
  const own: Attrs = { id: o.id, class: fileCardClasses(o) };
  const { dir, base } = filePathParts(o.path);
  const aside = o.asideHTML ? `<span class="file-card-aside">${o.asideHTML}</span>` : "";
  const note = o.note
    ? `<div${attrsHTML({ class: "file-card-note", "data-tone": fileCardToneAttr(o.noteTone) })}>` +
      `<span>${esc(o.note)}</span>${o.noteActionHTML ?? ""}</div>`
    : "";
  const body: Attrs = { class: "file-card-body", hidden: !o.open };
  return (
    `<article${attrsHTML(own)}${attrsHTML(o.attrs)}><header class="file-card-head">` +
    buttonHTML(fileCardToggle(o.toggle, o.open)) +
    `<span${attrsHTML({ class: "file-card-path", title: o.path })}><bdi>` +
    `<span class="file-card-dir">${esc(dir)}</span><span class="file-card-base">${esc(base)}</span></bdi></span>` +
    `${o.tagsHTML ?? ""}${aside}</header>${note}` +
    `<div${attrsHTML(body)}${attrsHTML(o.bodyAttrs)}>${o.bodyHTML ?? ""}</div></article>`
  );
}

export interface FileCardStripOptions {
  text: string;
  tone?: FileCardNoteTone;
  icon?: string;
  actionHTML?: string;
}

export function fileCardStripHTML(o: FileCardStripOptions): string {
  const own: Attrs = { class: "file-card-strip", "data-tone": fileCardToneAttr(o.tone) };
  const icon = o.icon ? icoSvg(o.icon, { size: "sm" }) : "";
  return `<div${attrsHTML(own)}>${icon}<span>${esc(o.text)}</span>${o.actionHTML ?? ""}</div>`;
}

export function fileCardLoadingHTML(lines = 4): string {
  return `<div class="file-card-loading">${skeletonHTML({ lines })}</div>`;
}

export function fileCardSkeletonHTML(lines = 6): string {
  return (
    `<div class="file-card file-card-open" aria-hidden="true">` +
    `<div class="file-card-head">${skeletonHTML()}</div>${fileCardLoadingHTML(lines)}</div>`
  );
}
