import { t } from "../../i18n";
import { buttonHTML } from "./button";
import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type PlayerTickTone = "ok" | "bad" | "off";

const TONES = new Set<string>(["ok", "bad", "off"]);

export interface PlayerTick {
  at: number;
  label: string;
  title?: string;
  tone?: PlayerTickTone;
  attrs?: Attrs;
}

export function playerAt(pct: number): string {
  return `${Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0)).toFixed(2)}%`;
}

export function playerTickAttrs(tick: PlayerTick): Attrs {
  const { tone = "ok" } = tick;
  if (!TONES.has(tone)) throw new Error(`player: no tick "${tone}"`); // i18n-ignore a programming error
  return {
    type: "button",
    class: tone === "ok" ? "player-tick" : `player-tick player-tick-${tone}`,
    // i18n-ignore an inline CSS position, not words
    style: `--at: ${playerAt(tick.at)}`,
    "aria-label": tick.label,
    title: tick.title,
  };
}

export function playerTicksHTML(ticks: readonly PlayerTick[]): string {
  return ticks
    .map((k) => `<button${attrsHTML(playerTickAttrs(k))}${attrsHTML(k.attrs)}></button>`)
    .join("");
}

export interface PlayerOptions {
  videoHTML: string;
  time: string;
  ticks?: readonly PlayerTick[];
  caption?: string;
  wide?: boolean;
  playAttrs?: Attrs;
  timeAttrs?: Attrs;
  fillAttrs?: Attrs;
  captionAttrs?: Attrs;
  cls?: string;
  attrs?: Attrs;
}

export function playerClasses(look: Pick<PlayerOptions, "wide" | "cls"> = {}): string {
  return ["player", look.wide && "player-wide", look.cls].filter(Boolean).join(" ");
}

export function playerFrameHTML(o: PlayerOptions): string {
  const play = buttonHTML({
    iconOnly: true,
    icon: "play",
    label: t("ui.player.play"),
    size: "sm",
    cls: "player-play",
    attrs: o.playAttrs,
  });
  return (
    `<div${attrsHTML({ class: playerClasses(o) })}${attrsHTML(o.attrs)}>` +
    `<div class="player-screen">${o.videoHTML}</div>` +
    `<div class="player-controls">${play}` +
    `<span class="player-time"${attrsHTML(o.timeAttrs)}>${esc(o.time)}</span>` +
    `<div class="player-track"><span class="player-fill" style="--at: 0%"${attrsHTML(o.fillAttrs)}></span>${playerTicksHTML(o.ticks ?? [])}</div>` +
    `</div>` +
    `<p class="player-caption" aria-live="polite"${attrsHTML(o.captionAttrs)}>${esc(o.caption)}</p>` +
    `</div>`
  );
}

export function setPlayerPlaying(button: HTMLElement, playing: boolean): void {
  const label = playing ? t("ui.player.pause") : t("ui.player.play");
  button.innerHTML = icoSvg(playing ? "pause" : "play");
  button.setAttribute("aria-label", label);
  button.title = label;
}

export function setPlayerAt(el: HTMLElement, pct: number): void {
  el.style.setProperty("--at", playerAt(pct));
}

export function setPlayerWide(player: HTMLElement, wide: boolean): void {
  player.classList.toggle("player-wide", wide);
}
