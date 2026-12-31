import { attrsHTML, esc, type Attrs } from "./dom";

export type ConsoleHeight = "sm" | "lg";
export type ConsoleTone = "quiet" | "accent" | "special" | "warn" | "ok";

const HEIGHTS = new Set<string>(["sm", "lg"]);
const TONES = new Set<string>(["quiet", "accent", "special", "warn", "ok"]);

export interface ConsoleLook {
  label: string;
  maxHeight?: ConsoleHeight;
  cls?: string;
}

export function consoleAttrs(o: ConsoleLook): Attrs {
  const { label, maxHeight = "lg", cls } = o;
  if (!label) throw new Error("console: needs a label"); // i18n-ignore a programming error
  if (!HEIGHTS.has(maxHeight)) throw new Error(`console: no height "${maxHeight}"`); // i18n-ignore a programming error
  return {
    class: ["console", `console-${maxHeight}`, cls].filter(Boolean).join(" "),
    role: "region",
    "aria-label": label,
    tabindex: "0",
  };
}

export interface ConsoleOptions extends ConsoleLook {
  text?: string;
  html?: string;
  id?: string;
  attrs?: Attrs;
}

export function consoleHTML(o: ConsoleOptions): string {
  const own: Attrs = { id: o.id, ...consoleAttrs(o) };
  return `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${o.html ?? esc(o.text)}</div>`;
}

export interface ConsoleEventOptions {
  head: string;
  text?: string;
  tone?: ConsoleTone;
  attrs?: Attrs;
}

export function consoleEventHTML(o: ConsoleEventOptions): string {
  const { head, text, tone = "quiet" } = o;
  if (!TONES.has(tone)) throw new Error(`console: no tone "${tone}"`); // i18n-ignore a programming error
  const own: Attrs = { class: "console-event", "data-tone": tone === "quiet" ? undefined : tone };
  const body = text ? `<span class="console-event-text">${esc(text)}</span>` : "";
  return `<div${attrsHTML(own)}${attrsHTML(o.attrs)}><span class="console-event-head">${esc(head)}</span>${body}</div>`;
}
