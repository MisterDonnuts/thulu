import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export interface VideoFrameLook {
  src: string;
  label: string;
  hint: string;
  cls?: string;
  play?: boolean;
  video?: Attrs;
  tracksHTML?: string;
  attrs?: Attrs;
}

export function videoFrameMarkup(o: VideoFrameLook): string {
  const own: Attrs = {
    type: "button",
    class: ["vv-frame", o.cls].filter(Boolean).join(" "),
    "aria-label": o.label,
    title: o.label,
    ...o.attrs,
  };
  const video: Attrs = {
    preload: "metadata",
    playsinline: true,
    tabindex: "-1",
    ...o.video,
    src: o.src,
  };
  const play =
    o.play === false
      ? ""
      : `<span class="vv-play" aria-hidden="true">${icoSvg("play", { size: "lg" })}</span>`;
  const expand = `<span class="vv-expand" aria-hidden="true">${icoSvg("maximize", { size: "sm" })}<span>${esc(o.hint)}</span></span>`;
  return `<button${attrsHTML(own)}><video${attrsHTML(video)}>${o.tracksHTML ?? ""}</video>${play}${expand}</button>`;
}
