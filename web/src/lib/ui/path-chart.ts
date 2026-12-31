import { attrsHTML, esc, type Attrs } from "./dom";
import { glyphHTML, type GlyphTone } from "./glyph";
import { isHexColor } from "./tag";

export const PATH_NODE_R = 13;
export const PATH_NODE_Y = 92;
const LABEL_Y = 16;
const LABEL_STEP = 13;
const BADGE_LIFT = 26;
const HALO = 5;

export type PathTone = "neutral" | "info" | "special" | "warn" | "danger";

const TONES = new Set<string>(["neutral", "info", "special", "warn", "danger"]);

function pathTone(tone: PathTone): PathTone {
  if (!TONES.has(tone)) throw new Error(`path chart: no tone "${tone}"`); // i18n-ignore a programming error
  return tone;
}

export interface PathBadge {
  icon: string;
  tone: PathTone;
  text: string;
  x: number;
  w: number;
}

export interface PathNode {
  x: number;
  lines: readonly string[];
  title: string;
  color?: string;
  value?: string;
  state?: "now" | "running";
  badges?: readonly PathBadge[];
  attrs?: Attrs;
}

export interface PathLink {
  from: number;
  to: number;
  title: string;
  tone?: PathTone;
  label?: string;
  depth?: number;
  labelWidth?: number;
  attrs?: Attrs;
}

export interface PathChartOptions {
  width: number;
  height: number;
  label: string;
  nodes: readonly PathNode[];
  links: readonly PathLink[];
  attrs?: Attrs;
}

const px = (v: number) => String(Math.round(v * 100) / 100);

function linkHTML(l: PathLink): string {
  const tone = pathTone(l.tone ?? "neutral");
  const mid = px((l.from + l.to) / 2);
  const end = `marker-end="url(#path-end-${tone})"`;
  const base = PATH_NODE_Y + PATH_NODE_R + 2;
  let shape: string;
  let text = "";
  if (l.depth === undefined) {
    shape = `<line class="path-line" x1="${px(l.from + PATH_NODE_R + 3)}" y1="${PATH_NODE_Y}" x2="${px(l.to - PATH_NODE_R - 5)}" y2="${PATH_NODE_Y}" ${end}/>`;
    if (l.label)
      text = `<text class="path-count" x="${mid}" y="${PATH_NODE_Y - 6}">${esc(l.label)}</text>`;
  } else {
    const back = l.to < l.from;
    const inset = back ? -3 : 3;
    shape = `<path class="path-line" d="M ${px(l.from + inset)} ${base} A ${px(Math.abs(l.to - l.from) / 2)} ${l.depth} 0 0 ${back ? 1 : 0} ${px(l.to - inset)} ${base}" ${end}/>`;
    const w = l.labelWidth;
    if (l.label && w) {
      text = `<g transform="translate(${mid} ${base + l.depth})"><rect class="path-pill" x="${px(-w / 2)}" y="-9" width="${px(w)}" height="18" rx="9"/><text class="path-pill-text" y="4">${esc(l.label)}</text></g>`;
    } else if (l.label) {
      text = `<text class="path-count" x="${mid}" y="${base + l.depth + 12}">${esc(l.label)}</text>`;
    }
  }
  const own: Attrs = {
    class: "path-link",
    "data-tone": tone,
    "data-skip": l.depth !== undefined && l.to > l.from,
  };
  return `<g${attrsHTML(own)}${attrsHTML(l.attrs)}><title>${esc(l.title)}</title>${shape}${text}</g>`;
}

function badgeHTML(b: PathBadge): string {
  const y = PATH_NODE_Y - PATH_NODE_R - BADGE_LIFT;
  return `<g class="path-badge" data-tone="${pathTone(b.tone)}" transform="translate(${px(b.x)} ${y})"><rect width="${px(b.w)}" height="16" rx="8"/><use href="#i-${esc(b.icon)}" x="4" y="2" width="12" height="12"/><text x="18" y="11.5">${esc(b.text)}</text></g>`;
}

function nodeHTML(n: PathNode): string {
  const x = px(n.x);
  const lines = n.lines
    .map(
      (l, i) =>
        `<text class="path-label" x="${x}" y="${LABEL_Y + i * LABEL_STEP}">${esc(l)}</text>`,
    )
    .join("");
  const halo = n.state
    ? `<circle class="path-halo" cx="${x}" cy="${PATH_NODE_Y}" r="${PATH_NODE_R + HALO}"/>`
    : "";
  const color = isHexColor(n.color) ? `--path-color:${n.color}` : undefined;
  const own: Attrs = { class: "path-node", "data-state": n.state, "data-unseen": !n.value };
  return (
    `<g${attrsHTML(own)}${attrsHTML(n.attrs)}><title>${esc(n.title)}</title>${lines}${halo}` +
    `<circle${attrsHTML({ class: "path-dot", cx: x, cy: String(PATH_NODE_Y), r: String(PATH_NODE_R), style: color })}/>` +
    `<text class="path-value" x="${x}" y="${PATH_NODE_Y + 4}">${esc(n.value)}</text>` +
    `${(n.badges ?? []).map(badgeHTML).join("")}</g>`
  );
}

export function pathChartHTML(o: PathChartOptions): string {
  const tones = [...new Set(o.links.map((l) => l.tone ?? "neutral"))];
  const ends = tones
    .map(
      (tone) =>
        `<marker id="path-end-${tone}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="path-end" data-tone="${tone}" d="M0 0 L10 5 L0 10 z"/></marker>`,
    )
    .join("");
  const w = px(o.width);
  const h = px(o.height);
  return (
    `<div${attrsHTML({ class: "path-chart" })}${attrsHTML(o.attrs)}>` +
    `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(o.label)}">` +
    `<defs>${ends}</defs>${o.links.map(linkHTML).join("")}${o.nodes.map(nodeHTML).join("")}</svg></div>`
  );
}

export interface PathLegendItem {
  label: string;
  node?: string;
  link?: PathTone;
  icon?: string;
  tone?: GlyphTone;
}

function legendKeyHTML(i: PathLegendItem): string {
  if (i.node) return `<b class="path-key-node">${esc(i.node)}</b>`;
  if (i.link) return `<i class="path-key-link" data-tone="${pathTone(i.link)}"></i>`;
  return i.icon ? glyphHTML({ icon: i.icon, tone: i.tone, size: "sm" }) : "";
}

export function pathLegendHTML(items: readonly PathLegendItem[]): string {
  return `<div class="path-legend">${items
    .map((i) => `<span class="path-legend-item">${legendKeyHTML(i)}${esc(i.label)}</span>`)
    .join("")}</div>`;
}
