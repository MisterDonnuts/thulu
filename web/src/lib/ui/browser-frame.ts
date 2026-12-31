import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type BrowserHand = "none" | "agent" | "bad" | "pausing" | "paused";

const HANDS = new Set<string>(["none", "agent", "bad", "pausing", "paused"]);

export function browserHand(hand: BrowserHand = "none"): string | undefined {
  if (!HANDS.has(hand)) throw new Error(`browser frame: no hand "${hand}"`); // i18n-ignore a programming error
  return hand === "none" ? undefined : hand;
}

export interface BrowserFrameOptions {
  label: string;
  src?: string;
  url?: string;
  message?: string;
  hand?: BrowserHand;
  cls?: string;
  attrs?: Attrs;
}

export const BROWSER_CURSOR = "M4 2.5 20 11l-7 2-3.2 7z";

export function browserFrameClasses(cls?: string): string {
  return ["browser", cls].filter(Boolean).join(" ");
}

export function browserFrameHTML(o: BrowserFrameOptions): string {
  const own: Attrs = { class: browserFrameClasses(o.cls), "data-hand": browserHand(o.hand) };
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>` +
    `<div class="browser-bar">${icoSvg("lock", { size: "sm" })}<span class="browser-url">${esc(o.url)}</span></div>` +
    `<div class="browser-view"><div${attrsHTML({ class: "browser-screen", hidden: !o.src })}>` +
    `<img${attrsHTML({ class: "browser-img", src: o.src, alt: o.label })}>` +
    `<img class="browser-peek" alt="" hidden>` +
    `<div class="browser-ring" hidden></div>` +
    `<div class="browser-picks"></div>` +
    `<span class="browser-cursor" aria-hidden="true" hidden><svg viewBox="0 0 24 24"><path d="${BROWSER_CURSOR}"/></svg></span>` +
    `</div><p${attrsHTML({ class: "browser-msg", role: "status", hidden: !!o.src })}>${esc(o.message)}</p></div></div>`
  );
}

export interface BrowserParts {
  frame: HTMLElement;
  url: HTMLElement;
  screen: HTMLElement;
  img: HTMLImageElement;
  peek: HTMLImageElement;
  ring: HTMLElement;
  picks: HTMLElement;
  cursor: HTMLElement;
  message: HTMLElement;
}

export function browserParts(root: ParentNode): BrowserParts {
  const q = (part: string) => {
    const el = root.querySelector(`.browser${part}`);
    if (!el) throw new Error(`browser frame: no .browser${part} inside`); // i18n-ignore a programming error
    return el;
  };
  return {
    frame: q("") as HTMLElement,
    url: q("-url") as HTMLElement,
    screen: q("-screen") as HTMLElement,
    img: q("-img") as HTMLImageElement,
    peek: q("-peek") as HTMLImageElement,
    ring: q("-ring") as HTMLElement,
    picks: q("-picks") as HTMLElement,
    cursor: q("-cursor") as HTMLElement,
    message: q("-msg") as HTMLElement,
  };
}

export function setBrowserHand(frame: HTMLElement, hand: BrowserHand): void {
  const v = browserHand(hand);
  if (v) frame.dataset.hand = v;
  else delete frame.dataset.hand;
}

export function setBrowserPointing(screen: HTMLElement, on: boolean): void {
  screen.toggleAttribute("data-pointing", on);
}

export interface BrowserBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const pct = (part: number, whole: number): string => `${((part / whole) * 100).toFixed(3)}%`;

export function browserPlace(
  b: BrowserBox,
  page: { width: number; height: number },
): Record<string, string> {
  if (!page.width || !page.height) return {};
  return {
    "--at-x": pct(b.x, page.width),
    "--at-y": pct(b.y, page.height),
    "--at-w": pct(b.width, page.width),
    "--at-h": pct(b.height, page.height),
  };
}

export function placeOnBrowser(
  el: HTMLElement | SVGElement,
  b: BrowserBox,
  page: { width: number; height: number },
): void {
  for (const [k, v] of Object.entries(browserPlace(b, page))) el.style.setProperty(k, v);
}

export interface BrowserPick {
  label: string;
  box: BrowserBox;
  attrs?: Attrs;
}

export function browserPicksHTML(
  picks: readonly BrowserPick[],
  page: { width: number; height: number },
): string {
  return picks
    .map((p, i) => {
      const place = Object.entries(browserPlace(p.box, page)).map(([k, v]) => `${k}:${v}`);
      const own: Attrs = {
        type: "button",
        class: "browser-pick",
        style: place.join(";"),
        "aria-label": p.label,
      };
      return `<button${attrsHTML(own)}${attrsHTML(p.attrs)}><b>${i + 1}</b></button>`;
    })
    .join("");
}

export function browserPlayHTML(o: { label: string; attrs?: Attrs }): string {
  const own: Attrs = { type: "button", class: "browser-play", "aria-label": o.label };
  return `<button${attrsHTML(own)}${attrsHTML(o.attrs)}><span>${icoSvg("play")}</span></button>`;
}

export function browserFilmEl(src: string): HTMLVideoElement {
  const v = document.createElement("video");
  v.className = "browser-film";
  v.src = src;
  v.controls = true;
  v.autoplay = true;
  v.playsInline = true;
  return v;
}
