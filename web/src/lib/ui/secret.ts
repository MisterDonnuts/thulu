import { inputHTML, type InputOptions } from "./control";
import { attrsHTML, esc, type Attrs } from "./dom";

export interface SecretRowLook {
  removing?: boolean;
  cls?: string;
}

export function secretRowClasses(look: SecretRowLook = {}): string {
  return ["secret-row", look.removing && "secret-row-removing", look.cls].filter(Boolean).join(" ");
}

export interface SecretField extends Pick<InputOptions, "type" | "attrs"> {
  label: string;
  value?: string;
  placeholder?: string;
}

export function secretFieldAttrs(f: SecretField): Attrs {
  return {
    value: f.value ?? "",
    placeholder: f.placeholder,
    "aria-label": f.label,
    autocomplete: f.type === "password" ? "new-password" : "off",
    ...f.attrs,
  };
}

export function checkSecretRow(o: {
  name?: unknown;
  nameField?: unknown;
  valueField?: unknown;
  status?: unknown;
}): void {
  if (Boolean(o.name) === Boolean(o.nameField))
    throw new Error("secret: a row has a name or a field to type it"); // i18n-ignore a programming error
  if (Boolean(o.status) === Boolean(o.valueField))
    throw new Error("secret: a row says its state or asks for a value"); // i18n-ignore a programming error
}

export interface SecretRowOptions extends SecretRowLook {
  name?: string;
  nameField?: SecretField;
  valueField?: SecretField;
  status?: string;
  actionsHTML?: string;
  id?: string;
  attrs?: Attrs;
}

export function secretRowHTML(o: SecretRowOptions): string {
  checkSecretRow(o);
  const name = o.nameField
    ? inputHTML({ mono: true, attrs: { spellcheck: "false", ...secretFieldAttrs(o.nameField) } })
    : `<span class="secret-name">${esc(o.name)}</span>`;
  const value = o.valueField
    ? inputHTML({ type: o.valueField.type, attrs: secretFieldAttrs(o.valueField) })
    : `<span class="secret-status">${esc(o.status)}</span>`;
  const own: Attrs = { id: o.id, class: secretRowClasses(o) };
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${name}${value}` +
    `<span class="secret-actions">${o.actionsHTML ?? ""}</span></div>`
  );
}
