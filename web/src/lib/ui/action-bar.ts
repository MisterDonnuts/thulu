import { attrsHTML, esc, type Attrs } from "./dom";

export interface ActionBarOptions {
  label: string;
  regionLabel?: string;
  actionsHTML: string;
  leadHTML?: string;
  sticky?: boolean;
  id?: string;
  cls?: string;
  attrs?: Attrs;
}

export function actionBarClasses(o: Pick<ActionBarOptions, "sticky" | "cls"> = {}): string {
  return ["action-bar", o.sticky && "action-bar-sticky", o.cls].filter(Boolean).join(" ");
}

export function actionBarHTML(o: ActionBarOptions): string {
  const own: Attrs = {
    id: o.id,
    class: actionBarClasses(o),
    role: "region",
    "aria-label": o.regionLabel ?? o.label,
  };
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${o.leadHTML ?? ""}` +
    `<span class="action-bar-label">${esc(o.label)}</span>` +
    `<div class="action-bar-actions">${o.actionsHTML}</div></div>`
  );
}
