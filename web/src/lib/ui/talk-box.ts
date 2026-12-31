import { buttonHTML } from "./button";
import { attrsHTML, esc, type Attrs } from "./dom";

export interface TalkText {
  label: string;
  id?: string;
  value?: string;
  placeholder?: string;
  rows?: number;
  attrs?: Attrs;
}

export interface TalkField {
  label: string;
  id?: string;
  placeholder?: string;
  who?: string;
  line?: string;
  attrs?: Attrs;
}

export interface TalkSend {
  label: string;
  id?: string;
  hidden?: boolean;
  attrs?: Attrs;
}

export interface TalkPart {
  html?: string;
  attrs?: Attrs;
}

export interface TalkBoxOptions {
  text?: TalkText;
  field?: TalkField;
  parts?: readonly TalkPart[];
  leadHTML?: string;
  trailHTML?: string;
  send: TalkSend;
  rowAttrs?: Attrs;
  floatHTML?: string;
  cls?: string;
  attrs?: Attrs;
}

export function talkBoxClasses(cls?: string): string {
  return ["talk-box", cls].filter(Boolean).join(" ");
}

export function checkTalkBox(o: Pick<TalkBoxOptions, "text" | "field">): void {
  if (!o.text === !o.field) throw new Error("talk box: a text or a field, one of the two"); // i18n-ignore a programming error
}

export function talkTextAttrs(x: TalkText): Attrs {
  return {
    class: "talk-text",
    id: x.id,
    rows: x.rows ?? 2,
    placeholder: x.placeholder,
    "aria-label": x.label,
  };
}

export function talkInputAttrs(x: TalkField): Attrs {
  return {
    class: "talk-input",
    type: "text",
    id: x.id,
    autocomplete: "off",
    placeholder: x.placeholder,
    "aria-label": x.label,
  };
}

function talkFieldHTML(x: TalkField): string {
  return (
    `<div class="talk-field"><input${attrsHTML(talkInputAttrs(x))}${attrsHTML(x.attrs)}>` +
    `<div class="talk-now" role="status"><span${attrsHTML({ class: "talk-who", hidden: !x.who })}>${esc(x.who)}</span>` +
    `<span class="talk-line">${esc(x.line)}</span></div></div>`
  );
}

export function talkPartHTML(p: TalkPart): string {
  return `<div class="talk-part"${attrsHTML(p.attrs)}>${p.html ?? ""}</div>`;
}

export function talkBoxHTML(o: TalkBoxOptions): string {
  checkTalkBox(o);
  const value = o.text?.value ?? "";
  const text = o.text
    ? `<textarea${attrsHTML(talkTextAttrs(o.text))}${attrsHTML(o.text.attrs)}>${value.startsWith("\n") ? "\n" : ""}${esc(value)}</textarea>`
    : "";
  const send = buttonHTML({
    iconOnly: true,
    icon: "arrow-up",
    variant: "primary",
    size: "lg",
    type: "submit",
    label: o.send.label,
    id: o.send.id,
    cls: "talk-send",
    attrs: { hidden: o.send.hidden, ...o.send.attrs },
  });
  return (
    `<form${attrsHTML({ class: talkBoxClasses(o.cls), novalidate: true })}${attrsHTML(o.attrs)}>` +
    `${(o.parts ?? []).map(talkPartHTML).join("")}${text}` +
    `<div class="talk-row"${attrsHTML(o.rowAttrs)}>${o.leadHTML ?? ""}${o.field ? talkFieldHTML(o.field) : ""}${o.trailHTML ?? ""}${send}</div>` +
    `${o.floatHTML ?? ""}</form>`
  );
}

export function setTalkNow(root: ParentNode, now: { who?: string; line: string }): void {
  const who = root.querySelector<HTMLElement>(".talk-who");
  if (who) {
    who.textContent = now.who ?? "";
    who.hidden = !now.who;
  }
  const line = root.querySelector<HTMLElement>(".talk-line");
  if (!line || line.textContent === now.line) return;
  line.textContent = now.line;
  line.title = now.line;
  line.removeAttribute("data-new");
  void line.offsetWidth;
  line.setAttribute("data-new", "");
}

export function setTalkFilled(root: ParentNode, on: boolean): void {
  root.querySelector(".talk-field")?.toggleAttribute("data-filled", on);
}
