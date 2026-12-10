// The inverted bar that holds what to do with the rows a person picked ("3 casos elegidos").
// No Astro twin yet: every bar is drawn at runtime.

import { attrsHTML, esc, type Attrs } from "./dom";

export interface ActionBarOptions {
  // Visible text, usually the count of picked rows.
  label: string;
  // The region's name for a screen reader; defaults to the label.
  regionLabel?: string;
  actionsHTML: string;
  // Markup before the label, such as a select-all checkbox.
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
