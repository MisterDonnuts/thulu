import { attrsHTML, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export const MASCOT_VIEW = "36 74 440 364";

export const MASCOT_BODY =
  "M256,81.3c58.1,0 105.3,49.7 106.9,111.8c0.1,4.3 2.6,7.2 7,7.7c8,0.8 16.1,1.7 24,3.3c4.8,1 9.6,2.1 14.4,3.4c9.1,2.4 17.6,4.5 26,-1.2c8.8,-5.9 12.4,-17.3 8.8,-27.2c-0.7,-2 -1.7,-3.8 -2.9,-5.6c-10.8,-15.2 -41.6,-11.8 -25.9,-21.7c12.4,-7.9 29.7,-4.1 40.7,5c16.5,13.7 21.2,37.4 13.4,57c-7.4,18.4 -24.6,31.6 -44,35c-10.8,1.9 -21.8,0.7 -32.6,2.5c-8.9,1.5 -17.5,4.5 -25.8,7.8c-1.4,0.5 -2.8,1.1 -4.2,1.7c-5.2,2.1 -5.9,5.9 -1.8,9.8c8.5,8.1 17.3,16.1 25.4,24.5c3,3.2 6,6.4 9,9.6c6.1,6.7 12,12.6 21.6,12.8c10.5,0.3 20.1,-6.6 23.5,-16.5c3.1,-9.4 0.2,-20.2 -7.4,-25.5c-4.6,-3.2 -14.3,-2.5 -14.6,-8.1c-0.1,-2.6 1.7,-4.9 4.3,-5.4c2.3,-0.7 4.9,-1.1 7.3,-1.1c18.7,-0.4 31.7,17.6 33.3,34.8c2.1,22 -12,42.6 -32.1,50.8c-14.4,5.9 -31.1,5.4 -45.3,-1.1c-10.8,-4.9 -20.3,-12.4 -30.8,-18c-10.4,-5.6 -21.6,-10.1 -33.1,-13.5c-5.3,-1.6 -8.6,1 -8.4,6.6c0.7,14.8 2.4,29.5 4.2,44.1c1.5,12 1.7,26.2 11.8,34.5c10.1,8.3 25.2,7.4 34.3,-1.9c6.3,-6.5 9.2,-17.4 4.5,-25.5c-2.8,-4.8 -12.2,-7.9 -10.2,-13.1c0.9,-2.4 3.5,-3.9 6.1,-3.3c2.5,0.3 5.1,1.1 7.4,2.1c16.8,7.7 19.9,29.7 13.2,45.2c-9.2,21.1 -33.1,31.9 -55.2,27.4c-16.2,-3.3 -30.4,-14.2 -38,-28.9c-5.8,-11.2 -8.7,-23.9 -12.9,-35.7c-5,-13.9 -10.8,-27.8 -17.5,-41.1c-1.3,-2.5 -2.7,-3.7 -4.2,-3.7c-1.5,0 -2.9,1.2 -4.2,3.7c-6.7,13.3 -12.5,27.2 -17.5,41.1c-4.3,11.8 -7.2,24.5 -12.9,35.7c-7.6,14.7 -21.8,25.6 -38,28.9c-22.1,4.5 -46.1,-6.3 -55.2,-27.4c-6.7,-15.5 -3.6,-37.5 13.2,-45.2c2.3,-1.1 4.9,-1.8 7.4,-2.1c2.6,-0.6 5.2,0.9 6.1,3.3c1.9,5.2 -7.4,8.3 -10.2,13.1c-4.7,8.1 -1.8,18.9 4.5,25.5c9,9.4 24.2,10.2 34.3,1.9c10.1,-8.3 10.4,-22.5 11.8,-34.5c1.8,-14.6 3.5,-29.3 4.2,-44.1c0.3,-5.6 -3,-8.2 -8.4,-6.6c-11.4,3.4 -22.6,7.9 -33.1,13.5c-10.5,5.6 -20,13.1 -30.8,18c-14.2,6.5 -30.9,7 -45.3,1.1c-20.1,-8.2 -34.2,-28.7 -32.1,-50.8c1.6,-17.1 14.6,-35.2 33.3,-34.8c2.4,0.1 5,0.4 7.3,1.1c2.6,0.5 4.4,2.9 4.3,5.4c-0.3,5.6 -10,4.9 -14.6,8.1c-7.6,5.3 -10.6,16.2 -7.4,25.5c3.3,9.9 13,16.8 23.5,16.5c9.6,-0.2 15.5,-6.1 21.6,-12.8c3,-3.2 5.9,-6.5 9,-9.6c8.1,-8.5 16.9,-16.4 25.4,-24.5c4,-3.9 3.3,-7.7 -1.8,-9.8c-1.4,-0.6 -2.8,-1.1 -4.2,-1.7c-8.4,-3.3 -16.9,-6.3 -25.8,-7.8c-10.8,-1.8 -21.8,-0.6 -32.6,-2.5c-19.4,-3.4 -36.6,-16.6 -44,-35c-7.8,-19.6 -3.2,-43.3 13.4,-57c11,-9.1 28.4,-12.8 40.7,-5c15.7,10 -15.1,6.6 -25.9,21.7c-1.2,1.7 -2.2,3.6 -2.9,5.6c-3.6,9.9 0,21.3 8.8,27.2c8.4,5.6 16.9,3.6 26,1.2c4.8,-1.3 9.5,-2.4 14.4,-3.4c7.9,-1.6 16,-2.5 24,-3.3c4.3,-0.4 6.8,-3.3 7,-7.7c1.6,-62 48.9,-111.8 106.9,-111.8zM256,269.4c30.7,0 58,-14.2 75.8,-36.5c3.5,-4.4 3.5,-10.2 0,-14.6c-17.8,-22.2 -45.1,-36.5 -75.8,-36.5c-30.7,0 -58,14.2 -75.8,36.5c-3.5,4.4 -3.5,10.2 0,14.6c17.8,22.2 45.1,36.5 75.8,36.5z";
export const MASCOT_IRIS = "M220.3,225.6a35.7,35.7 0 1 1 71.4,0a35.7,35.7 0 1 1 -71.4,0z";
export const MASCOT_LID = "M205 222q51 34 102 0";

export function mascotClasses(cls?: string): string {
  return ["mascot", cls].filter(Boolean).join(" ");
}

function mascotInnerHTML(): string {
  return (
    `<path class="mascot-body" fill-rule="evenodd" d="${MASCOT_BODY}"/>` +
    `<g class="mascot-eye"><path class="mascot-iris" d="${MASCOT_IRIS}"/>` +
    `<circle class="mascot-pupil" cx="256" cy="225.6" r="16.2"/></g>` +
    `<path class="mascot-lid" d="${MASCOT_LID}"/>`
  );
}

export interface MascotOptions {
  shut?: boolean;
  cls?: string;
}

export function mascotHTML(o: MascotOptions = {}): string {
  const own: Attrs = {
    class: mascotClasses(o.cls),
    viewBox: MASCOT_VIEW,
    "aria-hidden": "true",
    "data-shut": o.shut ? "" : undefined,
  };
  return `<svg${attrsHTML(own)}>${mascotInnerHTML()}</svg>`;
}

export function mascotLook(root: ParentNode, x: number, y: number): void {
  const eye = root.querySelector<SVGGElement>(".mascot-eye");
  if (eye) eye.style.transform = `translate(${(x - 0.5) * 48}px, ${(y - 1) * 13}px)`;
}

export function setMascotShut(root: ParentNode, shut: boolean): void {
  root.querySelector(".mascot")?.toggleAttribute("data-shut", shut);
}

export interface MascotButtonOptions extends MascotOptions {
  label: string;
  attrs?: Attrs;
}

export function mascotButtonHTML(o: MascotButtonOptions): string {
  const own: Attrs = {
    type: "button",
    class: "mascot-btn",
    "aria-label": o.label,
    title: o.label,
  };
  return `<button${attrsHTML(own)}${attrsHTML(o.attrs)}>${mascotHTML(o)}<span class="mascot-helper" hidden></span></button>`;
}

export type MascotHelperState = "idle" | "working" | "away";

const HELPER_STATES = new Set<string>(["idle", "working", "away"]);

export function setMascotHelper(
  root: ParentNode,
  icon: string,
  state: MascotHelperState = "idle",
): void {
  if (!HELPER_STATES.has(state)) throw new Error(`mascot: no helper state "${state}"`); // i18n-ignore a programming error
  const el = root.querySelector<HTMLElement>(".mascot-helper");
  if (!el) return;
  el.hidden = !icon;
  el.dataset.state = state;
  if (el.dataset.icon === icon) return;
  el.dataset.icon = icon;
  el.innerHTML = icon ? icoSvg(icon, { size: "sm" }) : "";
}
