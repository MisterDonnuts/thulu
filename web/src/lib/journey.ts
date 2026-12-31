import { t } from "../i18n";
import type { RunInfo } from "./activity";
import type { Visit } from "./rounds";
import {
  noteHTML,
  panelHTML,
  PATH_NODE_R,
  PATH_NODE_Y,
  pathChartHTML,
  pathLegendHTML,
  sectionHeadHTML,
  type PathLink,
  type PathTone,
} from "./ui";

export interface JourneyColumn {
  id: string;
  label: string;
  color: string;
  agent: string;
}

export interface JourneyQuestion {
  stage?: string;
  blocking?: boolean;
}

export interface JourneyInput {
  columns: readonly JourneyColumn[];
  visits: readonly Visit[];
  runs: readonly RunInfo[];
  questions: readonly JourneyQuestion[];
  stops: readonly string[];
  current: string;
  running: boolean;
  now: number;
  width: number;
  whys?: ReadonlyMap<number, string>;
}

export type BadgeKind = "now" | "run" | "q" | "blk" | "fail";

export interface JourneyBadge {
  kind: BadgeKind;
  icon: string;
  text: string;
  x: number;
  w: number;
}

export interface JourneyNode {
  col: JourneyColumn;
  x: number;
  visits: number;
  ms: number;
  questions: number;
  waited: number;
  stops: number;
  fails: number;
  moved: number;
  now: boolean;
  lines: string[];
  badges: JourneyBadge[];
}

export interface JourneyHop {
  from: string;
  to: string;
  back: boolean;
  person: boolean;
  rounds: number[];
  whys: string[];
}

export interface JourneyModel {
  W: number;
  running: boolean;
  height: number;
  nodes: JourneyNode[];
  hops: JourneyHop[];
  x: (id: string) => number;
  idx: (id: string) => number;
}

export const JOURNEY_MIN_W = 780;
const PAD_X = 58;
const FAILED = new Set(["failed", "not_started", "out_of_turns"]);

export function labelLines(label: string): string[] {
  const lines: string[] = [];
  for (const w of label.split(" ").filter(Boolean)) {
    const l = lines.at(-1);
    if (l && (l + " " + w).length <= 13) lines[lines.length - 1] = l + " " + w;
    else lines.push(w);
  }
  return lines;
}

function tally() {
  return { visits: 0, ms: 0, questions: 0, waited: 0, stops: 0, fails: 0, moved: 0 };
}

export function journeyModel(input: JourneyInput): JourneyModel | null {
  const cols = input.columns;
  const n = cols.length;
  if (!n) return null;
  const inner = input.width - (input.width < 700 ? 34 : 50);
  const W = Math.max(inner, JOURNEY_MIN_W);
  const step = n > 1 ? (W - PAD_X * 2) / (n - 1) : 0;
  const idx = (id: string) => cols.findIndex((c) => c.id === id);
  const x = (id: string) => (n > 1 ? PAD_X + idx(id) * step : W / 2);

  const per = new Map(cols.map((c) => [c.id, tally()]));
  for (const v of input.visits) {
    const p = per.get(v.stage);
    if (!p) continue;
    p.visits++;
    const end = v.until ? Date.parse(v.until) : input.now;
    const start = Date.parse(v.at);
    if (isFinite(end) && isFinite(start)) p.ms += Math.max(0, end - start);
    if (v.next?.byPerson) p.moved++;
  }
  for (const q of input.questions) {
    const p = per.get(q.stage ?? "");
    if (!p) continue;
    p.questions++;
    if (q.blocking) p.waited++;
  }
  for (const s of input.stops) {
    const p = per.get(s);
    if (p) p.stops++;
  }
  for (const r of input.runs) {
    const p = per.get(r.stage);
    if (p && FAILED.has(r.state)) p.fails++;
  }

  const byKey = new Map<string, JourneyHop>();
  input.visits.forEach((v, i) => {
    if (!i) return;
    const prev = input.visits[i - 1];
    if (idx(prev.stage) < 0 || idx(v.stage) < 0 || prev.stage === v.stage) return;
    const back = idx(v.stage) < idx(prev.stage);
    const key = `${prev.stage}>${v.stage}>${back && v.byPerson ? "p" : "a"}`;
    let h = byKey.get(key);
    if (!h) {
      h = { from: prev.stage, to: v.stage, back, person: v.byPerson, rounds: [], whys: [] };
      byKey.set(key, h);
    }
    h.rounds.push(v.round);
    const why = v.round !== prev.round ? input.whys?.get(v.round) : undefined;
    if (why) h.whys.push(`R${v.round}: ${why}`);
  });
  const hops = [...byKey.values()];
  const backs = hops.filter((h) => h.back);
  const maxDepth = Math.max(40, ...backs.map((h) => 22 + (idx(h.from) - idx(h.to)) * 13 + 10));
  const height = PATH_NODE_Y + PATH_NODE_R + maxDepth + 28;

  const nodes: JourneyNode[] = cols.map((col) => {
    const p = per.get(col.id) ?? tally();
    const now = col.id === input.current;
    const raw: Array<[BadgeKind, string, string]> = [];
    if (now)
      raw.push(
        input.running
          ? ["run", "play", t("lib.journey.now")]
          : ["now", "user", t("lib.journey.now")],
      );
    if (p.questions) raw.push(["q", "help", String(p.questions)]);
    if (p.stops) raw.push(["blk", "stop", String(p.stops)]);
    if (p.fails) raw.push(["fail", "x", String(p.fails)]);
    const widths = raw.map(([, , text]) => text.length * 6.5 + 24);
    let bx = x(col.id) - (widths.reduce((a, b) => a + b, 0) + (raw.length - 1) * 3) / 2;
    const badges = raw.map(([kind, icon, text], j) => {
      const b = { kind, icon, text, x: bx, w: widths[j] };
      bx += widths[j] + 3;
      return b;
    });
    return { col, x: x(col.id), ...p, now, lines: labelLines(col.label), badges };
  });

  return { W, running: input.running, height, nodes, hops, x, idx };
}

export function spanText(ms: number): string {
  const m = Math.round(ms / 60000);
  return m < 60
    ? t("lib.journey.minutes", { m })
    : t("lib.journey.hours", { h: Math.floor(m / 60), mm: String(m % 60).padStart(2, "0") });
}

function nodeTip(nd: JourneyNode): string {
  const lines = [nd.col.agent ? `${nd.col.label} · ${nd.col.agent}` : nd.col.label];
  lines.push(
    nd.visits
      ? t("lib.journey.tip.visited", { count: nd.visits, time: spanText(nd.ms) })
      : t("lib.journey.tip.unseen"),
  );
  if (nd.questions)
    lines.push(t("lib.journey.tip.questions", { count: nd.questions, waited: nd.waited }));
  if (nd.stops) lines.push(t("lib.journey.tip.stops", { count: nd.stops }));
  if (nd.fails) lines.push(t("lib.journey.tip.fails", { count: nd.fails }));
  if (nd.moved) lines.push(t("lib.journey.tip.moved", { count: nd.moved }));
  return lines.join("\n");
}

function forwardTip(h: JourneyHop, label: (id: string) => string): string {
  const rounds = h.rounds.map((r) => `R${r}`).join(", ");
  const base = t("lib.journey.tip.hop", {
    from: label(h.from),
    to: label(h.to),
    count: h.rounds.length,
    rounds,
  });
  return h.person ? `${base} · ${t("lib.journey.tip.by_person")}` : base;
}

const BADGE_TONE: Record<BadgeKind, PathTone> = {
  now: "warn",
  run: "info",
  q: "special",
  blk: "warn",
  fail: "danger",
};

const SKIP_DEPTH = 18;

function forwardLink(m: JourneyModel, h: JourneyHop, label: (id: string) => string): PathLink {
  const tip = forwardTip(h, label);
  const ends = { from: m.x(h.from), to: m.x(h.to) };
  if (m.idx(h.to) - m.idx(h.from) === 1) {
    return {
      ...ends,
      title: tip,
      label: h.rounds.length > 1 ? `×${h.rounds.length}` : undefined,
      attrs: { "data-hop": "forward" },
    };
  }
  const stages = m.nodes
    .slice(m.idx(h.from) + 1, m.idx(h.to))
    .map((nd) => nd.col.label)
    .join(", ");
  return {
    ...ends,
    title: `${tip} · ${t("lib.journey.tip.skipped", { stages })}`,
    label: t("lib.journey.skipped", { count: h.rounds.length }),
    depth: SKIP_DEPTH,
    attrs: { "data-hop": "skip" },
  };
}

function backLinks(m: JourneyModel, label: (id: string) => string): PathLink[] {
  const seen = new Map<string, number>();
  const span = (h: JourneyHop) => m.idx(h.from) - m.idx(h.to);
  const backs = m.hops.filter((h) => h.back).sort((a, b) => span(b) - span(a));
  return backs.map((h) => {
    const key = `${h.from}>${h.to}`;
    const nth = (seen.get(key) ?? -1) + 1;
    seen.set(key, nth);
    const count = h.rounds.length;
    const head = h.person
      ? t("lib.journey.tip.back_person", { to: label(h.to), count })
      : t("lib.journey.tip.back_agent", { from: label(h.from), to: label(h.to), count });
    return {
      from: m.x(h.from),
      to: m.x(h.to),
      title: [head, ...h.whys].join("\n"),
      tone: h.person ? "special" : "warn",
      label: h.rounds.map((r) => `R${r}`).join(" · "),
      labelWidth: 20 + count * 26,
      depth: 22 + span(h) * 13 + nth * 9,
      attrs: { "data-hop": h.person ? "person" : "agent" },
    };
  });
}

export function journeyChartHTML(m: JourneyModel): string {
  const label = (id: string) => m.nodes.find((nd) => nd.col.id === id)?.col.label ?? id;
  const here = m.running ? "running" : "now";
  return pathChartHTML({
    width: m.W,
    height: m.height,
    label: t("lib.journey.label"),
    links: [
      ...m.hops.filter((h) => !h.back).map((h) => forwardLink(m, h, label)),
      ...backLinks(m, label),
    ],
    nodes: m.nodes.map((nd) => ({
      x: nd.x,
      lines: nd.lines,
      title: nodeTip(nd),
      color: nd.col.color,
      value: nd.visits ? String(nd.visits) : undefined,
      state: nd.now ? here : undefined,
      badges: nd.badges.map((b) => ({ ...b, tone: BADGE_TONE[b.kind] })),
    })),
  });
}

function legendHTML(): string {
  return pathLegendHTML([
    { node: "7", label: t("lib.journey.legend.times") },
    { link: "warn", label: t("lib.journey.legend.agent_back") },
    { link: "special", label: t("lib.journey.legend.person_back") },
    { icon: "help", tone: "special", label: t("lib.journey.legend.questions") },
    { icon: "stop", tone: "warn", label: t("lib.journey.legend.stops") },
    { icon: "x", tone: "danger", label: t("lib.journey.legend.fails") },
    { label: t("lib.journey.legend.round") },
  ]);
}

export function journeyHTML(input: JourneyInput): string {
  const m = journeyModel(input);
  if (!m) return "";
  const head = sectionHeadHTML({
    title: t("lib.journey.title"),
    level: 4,
    asideHTML: noteHTML({ tag: "span", text: t("lib.journey.hint") }),
  });
  return `<div>${head}${panelHTML({ bodyHTML: journeyChartHTML(m), flush: true, footHTML: legendHTML() })}</div>`;
}
