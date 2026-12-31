import { attrsHTML, esc, type Attrs } from "./dom";

export type PaneBarEdge = "top" | "bottom" | "none";

const EDGES = new Set<string>(["top", "bottom", "none"]);

export function paneBarClasses(edge: PaneBarEdge = "top", cls?: string): string {
  if (!EDGES.has(edge)) throw new Error(`pane-bar: no edge "${edge}"`); // i18n-ignore a programming error
  return ["pane-bar", edge !== "none" && `pane-bar-${edge}`, cls].filter(Boolean).join(" ");
}

export function paneBarA11y(label?: string): Attrs {
  return { role: label ? "region" : undefined, "aria-label": label };
}

export interface PaneBarOptions {
  edge?: PaneBarEdge;
  label?: string;
  leadHTML?: string;
  title?: string;
  text?: string;
  html?: string;
  endHTML?: string;
  id?: string;
  cls?: string;
  attrs?: Attrs;
}

export function paneBarHTML(o: PaneBarOptions): string {
  const own: Attrs = { id: o.id, class: paneBarClasses(o.edge, o.cls), ...paneBarA11y(o.label) };
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${o.leadHTML ?? ""}` +
    (o.title ? `<strong class="pane-bar-title">${esc(o.title)}</strong>` : "") +
    (o.text ? `<span class="pane-bar-text">${esc(o.text)}</span>` : "") +
    (o.html ?? "") +
    (o.endHTML ? `<div class="pane-bar-end">${o.endHTML}</div>` : "") +
    `</div>`
  );
}
