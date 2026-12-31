import { buttonHTML } from "./button";
import { t } from "../../i18n";
import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type RunStepState = "done" | "doing" | "pending" | "bad" | "dropped";

const STATES = new Set<string>(["done", "doing", "pending", "bad", "dropped"]);

export interface RunStep {
  label: string;
  lead?: string;
  leadIcon?: string;
  time?: string;
  state?: RunStepState;
  current?: boolean;
  said?: string;
  belowHTML?: string;
  attrs?: Attrs;
}

export interface RunStepsLook {
  ruled?: boolean;
  timed?: boolean;
  size?: "sm" | "md";
  cls?: string;
}

const SIZES = new Set<string>(["sm", "md"]);

export function runStepsClasses(look: RunStepsLook = {}): string {
  const { size = "md" } = look;
  if (!SIZES.has(size)) throw new Error(`run steps: no size "${size}"`); // i18n-ignore a programming error
  return [
    "run-steps",
    look.ruled && "run-steps-ruled",
    look.timed && "run-steps-timed",
    size === "sm" && "run-steps-sm",
    look.cls,
  ]
    .filter(Boolean)
    .join(" ");
}

export function runStepAttrs(s: RunStep): Attrs {
  const { state = "done" } = s;
  if (!STATES.has(state)) throw new Error(`run steps: no state "${state}"`); // i18n-ignore a programming error
  return {
    type: "button",
    class: "run-step",
    "data-state": state === "done" ? undefined : state,
    "aria-current": s.current ? "step" : undefined,
  };
}

const runStepSaid = (s: RunStep): string =>
  s.said ? `<span class="visually-hidden"> (${esc(s.said)})</span>` : "";

export function runStepHTML(s: RunStep): string {
  const lead = s.leadIcon ? icoSvg(s.leadIcon, { size: "sm" }) : esc(s.lead);
  const time = s.time ? `<span class="run-step-time">${esc(s.time)}</span>` : "";
  const below = s.belowHTML ? `<div class="run-step-below">${s.belowHTML}</div>` : "";
  return (
    `<li class="run-step-item"><button${attrsHTML(runStepAttrs(s))}${attrsHTML(s.attrs)}>` +
    `<span class="run-step-lead">${lead}</span><span class="run-step-label">${esc(s.label)}</span>${runStepSaid(s)}${time}</button>${below}</li>`
  );
}

export interface RunStepsOptions extends RunStepsLook {
  label?: string;
  id?: string;
  attrs?: Attrs;
}

export function runStepsHTML(steps: readonly RunStep[], o: RunStepsOptions = {}): string {
  const own: Attrs = { id: o.id, class: runStepsClasses(o), "aria-label": o.label };
  return `<ol${attrsHTML(own)}${attrsHTML(o.attrs)}>${steps.map(runStepHTML).join("")}</ol>`;
}

export function markRunStep(button: HTMLElement, on: boolean): void {
  if (on) button.setAttribute("aria-current", "step");
  else button.removeAttribute("aria-current");
}

export type RunTrackState = "done" | "doing" | "pending" | "ok" | "bad";

const TRACK_STATES = new Set<string>(["done", "doing", "pending", "ok", "bad"]);

export interface RunTrackStep {
  label: string;
  name?: string;
  state?: RunTrackState;
  check?: boolean;
  current?: boolean;
  attrs?: Attrs;
}

export function runTrackAttrs(s: RunTrackStep): Attrs {
  const { state = "done" } = s;
  if (!TRACK_STATES.has(state)) throw new Error(`run track: no state "${state}"`); // i18n-ignore a programming error
  return {
    type: "button",
    class: "run-track-step",
    "data-state": state === "done" ? undefined : state,
    "aria-label": s.name ?? s.label,
    "aria-current": s.current ? "step" : undefined,
    title: s.label,
  };
}

export function runTrackIcon(s: RunTrackStep): string {
  if (!s.check) return "";
  return s.state === "bad" ? "x" : "check";
}

export function runTrackStepHTML(s: RunTrackStep): string {
  const icon = runTrackIcon(s);
  const item: Attrs = { class: s.check ? "run-track-item run-track-check" : "run-track-item" };
  return `<li${attrsHTML(item)}><button${attrsHTML(runTrackAttrs(s))}${attrsHTML(s.attrs)}>${icon ? icoSvg(icon, { size: "sm" }) : ""}</button></li>`;
}

export function runTrackHTML(
  steps: readonly RunTrackStep[],
  o: { label: string; cls?: string; attrs?: Attrs },
): string {
  const own: Attrs = {
    class: ["run-track", o.cls].filter(Boolean).join(" "),
    "aria-label": o.label,
  };
  return `<ol${attrsHTML(own)}${attrsHTML(o.attrs)}>${steps.map(runTrackStepHTML).join("")}</ol>`;
}

export type CheckState = "ok" | "bad" | "none";

export interface CheckCompare {
  label: string;
  text: string;
}

export interface CheckAction {
  label: string;
  title?: string;
  attrs?: Attrs;
}

export interface CheckResult {
  label: string;
  state: CheckState;
  note?: string;
  compare?: readonly CheckCompare[];
  action?: CheckAction;
  attrs?: Attrs;
}

export const COMPARE_CLAMP = 240;

export function checkCompareHTML(c: CheckCompare): string {
  const p = `<p><b>${esc(c.label)}</b> ${esc(c.text)}</p>`;
  if (c.text.length <= COMPARE_CLAMP) return p;
  return (
    `<div class="check-result-long">${p}<details class="check-result-more"><summary>` +
    `<span class="check-result-all">${esc(t("ui.run_steps.show_all"))}</span>` +
    `<span class="check-result-less">${esc(t("ui.run_steps.show_less"))}</span>` +
    `</summary></details></div>`
  );
}

const CHECK_ICONS: Record<CheckState, string> = { ok: "check", bad: "x", none: "minus" };

export function checkResultIcon(state: CheckState): string {
  if (!(state in CHECK_ICONS)) throw new Error(`check result: no state "${state}"`); // i18n-ignore a programming error
  return CHECK_ICONS[state];
}

export function checkResultWord(state: CheckState): string {
  if (state === "none") return "";
  return state === "ok" ? t("ui.run_steps.ok") : t("ui.run_steps.bad");
}

export function checkResultHTML(c: CheckResult): string {
  const word = checkResultWord(c.state);
  const said = word ? `<span class="visually-hidden">${esc(word)} </span>` : "";
  const note = c.note ? ` <span class="check-result-note">${esc(c.note)}</span>` : "";
  const box = c.compare?.length
    ? `<div class="check-result-box">${c.compare.map(checkCompareHTML).join("")}</div>`
    : "";
  const action = c.action
    ? buttonHTML({ ...c.action, variant: "link", cls: "check-result-go" })
    : "";
  return (
    `<li${attrsHTML({ class: "check-result", "data-state": c.state })}${attrsHTML(c.attrs)}>` +
    `${icoSvg(checkResultIcon(c.state), { size: "sm", cls: "check-result-ico" })}` +
    `<div class="check-result-text">${said}${esc(c.label)}${note}${box}</div>${action}</li>`
  );
}

export function checkResultsHTML(
  items: readonly CheckResult[],
  o: { cls?: string; attrs?: Attrs } = {},
): string {
  const own: Attrs = { class: ["check-results", o.cls].filter(Boolean).join(" ") };
  return `<ul${attrsHTML(own)}${attrsHTML(o.attrs)}>${items.map(checkResultHTML).join("")}</ul>`;
}
