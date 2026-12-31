import { t } from "../../i18n";
import type { Finding, StepView } from "../tests-api";
import { badgeHTML, type BadgeTone } from "../ui/badge";
import { buttonHTML } from "../ui/button";
import { calloutHTML, type CalloutTone } from "../ui/callout";
import { disclosureHTML } from "../ui/disclosure";
import { esc } from "../ui/dom";
import { listRowsHTML } from "../ui/list-row";
import { metaLineHTML } from "../ui/meta";
import { noteHTML } from "../ui/note";
import { outcomeMarkHTML, type ResultTone } from "../ui/outcome";
import { panelHTML, sectionHeadHTML } from "../ui/panel";
import {
  playerFrameHTML,
  setPlayerAt,
  setPlayerPlaying,
  setPlayerWide,
  type PlayerTick,
} from "../ui/player";
import {
  checkResultsHTML,
  markRunStep,
  runStepsHTML,
  type CheckResult,
  type RunStepState,
} from "../ui/run-steps";
import { thumbHTML } from "../ui/thumb";
import { openVideoFrame, videoFrameHTML, type VideoChapter } from "../video-viewer";

export type BandTone = ResultTone;

export interface BandInput {
  tone: BandTone;
  icon: string;
  title: string;
  meta: string;
  metaParts?: string[];
  titleTag?: "h2" | "h3";
  bodyHTML?: string;
  extraHTML?: string;
  actionsHTML?: string;
}

const SPRITE_NAME = /^[a-z][a-z0-9-]*$/;

const CALLOUT_TONE: Record<BandTone, CalloutTone> = {
  ok: "ok",
  danger: "danger",
  warn: "warn",
  accent: "accent",
  muted: "info",
};

export function bandHTML(b: BandInput): string {
  const sprite = SPRITE_NAME.test(b.icon);
  return calloutHTML({
    size: "lg",
    tone: CALLOUT_TONE[b.tone],
    level: b.titleTag === "h3" ? 3 : 2,
    title: b.title,
    markHTML: outcomeMarkHTML({
      tone: b.tone,
      icon: sprite ? b.icon : undefined,
      glyph: sprite ? undefined : b.icon,
    }),
    metaHTML: metaLineHTML(b.metaParts?.length ? b.metaParts : [b.meta]),
    bodyHTML: (b.bodyHTML ?? "") + (b.extraHTML ?? ""),
    actionsHTML: b.actionsHTML,
  });
}

export interface StepsOptions {
  current: number;
  failed?: { step: number; check: number };
  stopAt?: number;
  stepError?: string;
  showTimes: boolean;
  shotURL?: (id: string) => string;
  noVerdicts?: boolean;
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function seconds(ms: number): string {
  return t("tests.common.steps.seconds", {
    n: new Intl.NumberFormat(document.documentElement.lang || undefined, {
      maximumFractionDigits: 1,
    }).format(ms / 1000),
  });
}

function stepRan(s: StepView, i: number, o: StepsOptions): boolean {
  if (o.stopAt !== undefined && i > o.stopAt) return false;
  return s.ran || s.checks.some((c) => c.pass !== null);
}

function checkResult(c: StepView["checks"][number], ran: boolean, noVerdicts = false): CheckResult {
  if (noVerdicts || !ran || c.pass === null) {
    return {
      label: c.label,
      state: "none",
      note: ran || noVerdicts ? undefined : t("tests.common.steps.not_reached"),
    };
  }
  if (c.pass) return { label: c.label, state: "ok" };
  return {
    label: c.label,
    state: "bad",
    compare: [
      { label: t("tests.common.steps.expected"), text: c.expected },
      { label: t("tests.common.steps.observed"), text: c.observed },
    ].filter((x) => x.text),
  };
}

function belowStepHTML(s: StepView, ran: boolean, error: string, o: StepsOptions): string {
  const under: string[] = [];
  if (error) under.push(noteHTML({ text: error, tone: "danger" }));
  if (s.wait_cut_ms > 0)
    under.push(
      noteHTML({ text: t("tests.common.steps.wait_cut", { time: seconds(s.wait_cut_ms) }) }),
    );
  if (o.shotURL)
    under.push(
      ...s.shot_artifact_ids.map((id) =>
        buttonHTML({
          label: t("tests.common.steps.shot"),
          variant: "link",
          size: "sm",
          attrs: { "data-tp-shot": id },
        }),
      ),
    );
  if (s.checks.length)
    under.push(checkResultsHTML(s.checks.map((c) => checkResult(c, ran, o.noVerdicts))));
  return under.join("");
}

function stepState(ran: boolean, failed: boolean, noVerdicts?: boolean): RunStepState {
  if (failed) return "bad";
  return ran || noVerdicts ? "done" : "pending";
}

export function stepsHTML(steps: StepView[], o: StepsOptions): string {
  return runStepsHTML(
    steps.map((s, i) => {
      const ran = stepRan(s, i, o);
      const failed = o.failed?.step === i || (ran && Boolean(s.error));
      const error = failed ? (o.failed?.step === i && o.stepError ? o.stepError : s.error) : "";
      return {
        label: s.label,
        lead: String(i + 1),
        time: o.showTimes && s.start_ms !== null ? clock(s.start_ms) : "",
        state: stepState(ran, failed, o.noVerdicts),
        current: i === o.current,
        belowHTML: belowStepHTML(s, ran, error, o),
        attrs: { "data-tp-step": i },
      };
    }),
    { ruled: true },
  );
}

export interface PlayerOptions {
  videoURL: string;
  posterURL?: string;
  steps: StepView[];
  current: number;
  failedSteps: number[];
  stopAt?: number;
  label: string;
  note?: string;
  title?: string;
}

function stepsLength(steps: StepView[]): number {
  return steps.reduce((m, s) => Math.max(m, s.end_ms ?? s.start_ms ?? 0), 0);
}

function percent(ms: number, total: number): number {
  return total > 0 ? (ms / total) * 100 : 0;
}

export function playerTicks(
  o: Pick<PlayerOptions, "steps" | "failedSteps" | "stopAt">,
  total: number,
): PlayerTick[] {
  return o.steps.flatMap((s, i) => {
    if (s.start_ms === null) return [];
    const off = o.stopAt !== undefined && i > o.stopAt;
    return [
      {
        at: percent(s.start_ms, total),
        label: t("tests.common.player.step", { n: i + 1 }),
        title: s.label,
        tone: off ? ("off" as const) : o.failedSteps.includes(i) ? ("bad" as const) : undefined,
        attrs: { "data-tp-tick": i, "data-tp-ms": s.start_ms },
      },
    ];
  });
}

export function playerHTML(o: PlayerOptions): string {
  const total = stepsLength(o.steps);
  return (
    playerFrameHTML({
      videoHTML: videoFrameHTML({
        src: o.videoURL,
        title: o.title ?? o.label,
        video: { "data-tp-video": "", poster: o.posterURL, "aria-label": o.label },
        play: false,
        delegated: false,
        attrs: { "data-tp-expand": "" },
      }),
      time: `0:00 / ${clock(total)}`,
      ticks: playerTicks(o, total),
      caption: o.steps[o.current]?.label ?? "",
      playAttrs: { "data-tp-play": "" },
      timeAttrs: { "data-tp-time": "" },
      fillAttrs: { "data-tp-fill": "" },
      captionAttrs: { "data-tp-cap": "" },
      attrs: { "data-tp-player": "" },
    }) +
    noteHTML({ text: o.note ?? t("tests.common.player.note"), size: "xs", cls: "tp-player-note" })
  );
}

const SEEK_SLACK_MS = 1;

export function stepAt(steps: StepView[], ms: number): number {
  let at = -1;
  steps.forEach((s, i) => {
    if (s.start_ms !== null && s.start_ms <= ms + SEEK_SLACK_MS) at = i;
  });
  return at;
}

export function playerChapters(steps: StepView[]): VideoChapter[] {
  return steps.flatMap((s) =>
    s.start_ms === null ? [] : [{ start: s.start_ms / 1000, title: s.label }],
  );
}

export function bindPlayer(
  host: HTMLElement,
  steps: StepView[],
  signal: AbortSignal,
  onStep: (i: number) => void,
): void {
  const video = host.querySelector<HTMLVideoElement>("[data-tp-video]");
  const player = host.querySelector<HTMLElement>("[data-tp-player]");
  let current = -1;

  const mark = (i: number) => {
    if (i === current) return;
    current = i;
    for (const b of host.querySelectorAll<HTMLElement>("[data-tp-step]")) {
      markRunStep(b, Number(b.dataset.tpStep) === i);
    }
    const cap = host.querySelector<HTMLElement>("[data-tp-cap]");
    if (cap) cap.textContent = steps[i]?.label ?? "";
    onStep(i);
  };

  const paintTime = () => {
    if (!video) return;
    const dur =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration * 1000
        : stepsLength(steps);
    const now = video.currentTime * 1000;
    const time = host.querySelector<HTMLElement>("[data-tp-time]");
    if (time) time.textContent = `${clock(now)} / ${clock(dur)}`;
    const fill = host.querySelector<HTMLElement>("[data-tp-fill]");
    if (fill) setPlayerAt(fill, percent(now, dur));
  };

  const seek = (i: number) => {
    const s = steps.at(i);
    if (!s) return;
    if (video && s.start_ms !== null) {
      video.currentTime = s.start_ms / 1000;
      paintTime();
    }
    mark(i);
  };

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      const step = el.closest<HTMLElement>("[data-tp-step], [data-tp-tick]");
      if (step) {
        seek(Number(step.dataset.tpStep ?? step.dataset.tpTick));
        return;
      }
      const expand = el.closest<HTMLElement>("[data-tp-expand]");
      if (expand) {
        openVideoFrame(expand, undefined, playerChapters(steps));
        return;
      }
      if (el.closest("[data-tp-play]") && video) {
        if (video.paused) void video.play().catch(() => undefined);
        else video.pause();
      }
    },
    { signal },
  );

  if (!video) return;
  const playBtn = host.querySelector<HTMLElement>("[data-tp-play]");
  const paintPlay = () => {
    if (!playBtn) return;
    setPlayerPlaying(playBtn, !video.paused);
  };
  video.addEventListener("play", paintPlay, { signal });
  video.addEventListener("pause", paintPlay, { signal });
  video.addEventListener("ended", paintPlay, { signal });
  video.addEventListener(
    "timeupdate",
    () => {
      paintTime();
      const i = stepAt(steps, video.currentTime * 1000);
      const same = current >= 0 && steps[current]?.start_ms === steps[i]?.start_ms;
      if (i >= 0 && !same) mark(i);
    },
    { signal },
  );
  video.addEventListener(
    "loadedmetadata",
    () => {
      const wide = video.videoWidth >= video.videoHeight;
      if (player) setPlayerWide(player, wide);
      host.closest(".tp-cbody")?.classList.toggle("tp-cbody-wide", wide);
      const total = video.duration * 1000;
      if (Number.isFinite(total) && total > 0) {
        for (const tk of host.querySelectorAll<HTMLElement>("[data-tp-tick]"))
          setPlayerAt(tk, percent(Number(tk.dataset.tpMs), total));
      }
      paintTime();
    },
    { signal },
  );
}

export interface TechOptions {
  findings: Finding[];
  steps: StepView[];
  shots: string[];
  reportMD: string;
  takeURL: string;
  md: (s: string) => string;
  shotURL?: (id: string) => string;
}

const FINDING_TONE: Record<string, BadgeTone> = {
  http: "warn",
  failed: "danger",
  pageerror: "danger",
  console: "neutral",
};

export function findingKind(kind: string): string {
  switch (kind) {
    case "http":
      return t("tests.common.tech.kind.http");
    case "failed":
      return t("tests.common.tech.kind.failed");
    case "pageerror":
      return t("tests.common.tech.kind.pageerror");
    default:
      return t("tests.common.tech.kind.console");
  }
}

function findingText(f: Finding): string {
  if (f.kind === "http") return [f.status ? String(f.status) : "", f.url].filter(Boolean).join(" ");
  return f.text || f.url;
}

export function techSummary(o: Pick<TechOptions, "findings" | "shots" | "reportMD">): string[] {
  const errors = o.findings.reduce((n, f) => n + Math.max(1, f.count), 0);
  const parts = [
    errors ? t("tests.common.tech.errors", { count: errors }) : t("tests.common.tech.no_errors"),
  ];
  if (o.shots.length) parts.push(t("tests.common.tech.shots", { count: o.shots.length }));
  if (o.reportMD.trim()) parts.push(t("tests.common.tech.report"));
  return parts;
}

function techSectionHTML(title: string, bodyHTML: string): string {
  return `<section>${sectionHeadHTML({ title, level: 4 })}${bodyHTML}</section>`;
}

export function techHTML(o: TechOptions): string {
  const sections: string[] = [];
  if (o.findings.length)
    sections.push(
      techSectionHTML(
        t("tests.common.tech.errors_title"),
        listRowsHTML(
          o.findings.map((f) => ({
            size: "sm",
            wrap: "all",
            flush: true,
            leadHTML: badgeHTML(findingKind(f.kind), FINDING_TONE[f.kind] ?? "neutral", {
              size: "sm",
            }),
            title: findingText(f),
            aside: f.count > 1 ? t("tests.common.tech.times", { count: f.count }) : undefined,
          })),
          { as: "ul" },
        ),
      ),
    );
  const cut = o.steps.filter((s) => s.wait_cut_ms > 0);
  if (cut.length) {
    const lines = cut
      .map((s) => t("tests.common.tech.cut_at", { time: seconds(s.wait_cut_ms), n: s.index + 1 }))
      .join("; ");
    sections.push(
      techSectionHTML(
        t("tests.common.tech.times_title"),
        noteHTML({ text: t("tests.common.tech.cut_waits", { lines }), tone: "neutral" }),
      ),
    );
  }
  if (o.shots.length && o.shotURL) {
    const shotURL = o.shotURL;
    const thumbs = o.shots
      .map((id, i) =>
        thumbHTML({
          src: shotURL(id),
          label: t("tests.common.tech.shot_n", { n: i + 1 }),
          attrs: { "data-tp-shot": id },
        }),
      )
      .join("");
    sections.push(
      techSectionHTML(
        t("tests.common.tech.shots_title"),
        `<div class="thumb-list">${thumbs}</div>`,
      ),
    );
  }
  if (o.reportMD.trim())
    sections.push(
      techSectionHTML(
        t("tests.common.tech.report_title"),
        `<div class="md">${o.md(o.reportMD)}</div>`,
      ),
    );
  if (o.takeURL)
    sections.push(
      `<div>${buttonHTML({
        label: t("tests.common.tech.take"),
        icon: "download",
        variant: "link",
        href: o.takeURL,
        attrs: { download: "", "data-astro-prefetch": "false" },
      })}</div>`,
    );
  return panelHTML({
    tag: "div",
    cls: "tp-panel",
    bodyHTML: disclosureHTML({
      variant: "row",
      summaryHTML: `${esc(t("tests.common.tech.title"))} ${metaLineHTML(techSummary(o), { tag: "span", inline: true, cls: "tp-tech-sum" })}`,
      bodyHTML: `<div class="panel-stack tp-tech-body">${sections.join("")}</div>`,
    }),
    flush: true,
  });
}
