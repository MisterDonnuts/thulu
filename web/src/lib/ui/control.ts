import { attrsHTML, esc, type Attrs } from "./dom";

export type InputType =
  "text" | "password" | "number" | "email" | "url" | "search" | "tel" | "hidden";

export type InputLook = "field" | "title";

export type SelectSize = "md" | "sm";

const INPUT_TYPES = new Set<string>([
  "text",
  "password",
  "number",
  "email",
  "url",
  "search",
  "tel",
  "hidden",
]);
const INPUT_LOOKS = new Set<string>(["field", "title"]);
const SELECT_SIZES = new Set<string>(["md", "sm"]);

export interface InputOptions {
  type?: InputType;
  look?: InputLook;
  mono?: boolean;
  cls?: string;
  attrs?: Attrs;
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
}

export interface SelectOptionGroup {
  group: string;
  options: SelectOption[];
}

export type SelectChoice = SelectOption | SelectOptionGroup;

export interface SelectOptions {
  options: SelectChoice[];
  value?: string;
  size?: SelectSize;
  cls?: string;
  attrs?: Attrs;
}

export interface TextareaOptions {
  value?: string;
  look?: InputLook;
  mono?: boolean;
  code?: boolean;
  grow?: boolean;
  cls?: string;
  attrs?: Attrs;
}

const classes = (...names: Array<string | false | undefined>) =>
  names.filter(Boolean).join(" ") || undefined;

export function inputAttrs(o: InputOptions = {}): Attrs {
  const { type = "text", look = "field", mono, cls, attrs } = o;
  if (!INPUT_TYPES.has(type)) throw new Error(`input: no type "${type}"`); // i18n-ignore a programming error
  if (!INPUT_LOOKS.has(look)) throw new Error(`input: no look "${look}"`); // i18n-ignore a programming error
  return {
    ...attrs,
    type,
    class: classes(look === "title" && "input-title", mono && "mono", cls),
  };
}

export function selectClasses(size: SelectSize = "md", cls?: string): string | undefined {
  if (!SELECT_SIZES.has(size)) throw new Error(`select: no size "${size}"`); // i18n-ignore a programming error
  return classes(size === "sm" && "select-sm", cls);
}

export function textareaClasses(
  o: Pick<TextareaOptions, "look" | "mono" | "code" | "grow" | "cls"> = {},
): string | undefined {
  const { look = "field" } = o;
  if (!INPUT_LOOKS.has(look)) throw new Error(`textarea: no look "${look}"`); // i18n-ignore a programming error
  return classes(
    look === "title" && "input-title",
    o.mono && "mono",
    o.code && "textarea-code",
    o.grow && "textarea-grow",
    o.cls,
  );
}

export type TextareaDrop = "over" | "busy";

export function setTextareaDrop(el: HTMLTextAreaElement, state: TextareaDrop | null): void {
  if (state) el.dataset.drop = state;
  else delete el.dataset.drop;
}

export function inputHTML(o: InputOptions = {}): string {
  return `<input${attrsHTML(inputAttrs(o))}>`;
}

export function optionAttrs(o: SelectOption, value?: string): Attrs {
  return { value: o.value, selected: o.value === value, disabled: o.disabled, title: o.title };
}

export function optionsHTML(options: SelectChoice[], value?: string): string {
  return options
    .map((x) =>
      "group" in x
        ? `<optgroup${attrsHTML({ label: x.group })}>${optionsHTML(x.options, value)}</optgroup>`
        : `<option${attrsHTML(optionAttrs(x, value))}>${esc(x.label)}</option>`,
    )
    .join("");
}

export function selectHTML(o: SelectOptions): string {
  return `<select${attrsHTML({ ...o.attrs, class: selectClasses(o.size, o.cls) })}>${optionsHTML(o.options, o.value)}</select>`;
}

export function textareaHTML(o: TextareaOptions = {}): string {
  const value = o.value ?? "";
  const text = value.startsWith("\n") ? `\n${value}` : value;
  const own: Attrs = { spellcheck: o.code ? "false" : undefined, ...o.attrs };
  return `<textarea${attrsHTML({ ...own, class: textareaClasses(o) })}>${esc(text)}</textarea>`;
}
