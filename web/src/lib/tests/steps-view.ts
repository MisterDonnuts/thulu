import { t } from "../../i18n";
import type { Finding, StepView } from "../tests-api";
import { badgeHTML, type BadgeTone } from "../ui/badge";
import { disclosureHTML } from "../ui/disclosure";
import { attrsHTML, esc } from "../ui/dom";
import { icoSvg } from "../ui/icon";
import { openVideoFrame, videoFrameHTML, type VideoChapter } from "../video-viewer";

export type BandTone = "ok" | "danger" | "warn" | "muted" | "accent";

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

export function metaHTML(parts: string[]): string {
  const spans = parts
    .filter(Boolean)
    .map((p) => `<span>${esc(p)}</span>`)
    .join("");
  return `<p class="tp-meta">${spans}</p>`;
}

export function metaInlineHTML(parts: string[], cls = ""): string {
  const spans = parts
    .filter(Boolean)
    .map((p) => `<span>${esc(p)}</span>`)
    .join("");
  return `<span class="tp-meta tp-meta-in${cls ? ` ${cls}` : ""}">${spans}</span>`;
}

export function bandHTML(b: BandInput): string {
  const tag = b.titleTag ?? "h2";
  const glyph = SPRITE_NAME.test(b.icon)
    ? icoSvg(b.icon)
    : `<span class="tp-band-glyph">${esc(b.icon)}</span>`;
  const meta = b.metaParts?.length
    ? metaHTML(b.metaParts)
    : b.meta
      ? `<p class="tp-meta">${esc(b.meta)}</p>`
      : "";
  const body = b.bodyHTML ? `<div class="tp-band-body">${b.bodyHTML}</div>` : "";
  const actions = b.actionsHTML ? `<div class="tp-band-actions">${b.actionsHTML}</div>` : "";
  return (
    `<section${attrsHTML({ class: `tp-band tp-band-${b.tone}` })}>` +
    `<span class="tp-band-ic" aria-hidden="true">${glyph}</span>` +
    `<div class="tp-band-main"><div class="tp-band-head"><${tag} class="tp-band-title">${esc(b.title)}</${tag}>${meta}</div>` +
    `${body}${b.extraHTML ?? ""}${actions}</div></section>`
  );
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

export const CHECK_TEXT_CLAMP = 240;

export function checkTextHTML(label: string, text: string): string {
  const p = `<p><b>${esc(label)}</b> ${esc(text)}</p>`;
  if (text.length <= CHECK_TEXT_CLAMP) return p;
  return (
    `<div class="tp-ck-long">${p}<details class="tp-ck-more"><summary>` +
    `<span class="tp-ck-more-open">${esc(t("tests.common.steps.show_all"))}</span>` +
    `<span class="tp-ck-more-close">${esc(t("tests.common.steps.show_less"))}</span>` +
    `</summary></details></div>`
  );
}

function checkHTML(
  c: StepView["checks"][number],
  ran: boolean,
  failedHere: boolean,
  noVerdicts = false,
): string {
  if (noVerdicts || !ran || c.pass === null) {
    const glyph = "–";
    const note =
      ran || noVerdicts
        ? ""
        : ` <span class="tp-ck-note">${esc(t("tests.common.steps.not_reached"))}</span>`;
    return `<li class="tp-ck tp-ck-none"><span class="tp-ck-ic" aria-hidden="true">${glyph}</span><span>${esc(c.label)}${note}</span></li>`;
  }
  if (c.pass) {
    return (
      `<li class="tp-ck tp-ck-ok"><span class="tp-ck-ic">${icoSvg("check", { size: "sm" })}</span>` +
      `<span><span class="visually-hidden">${esc(t("tests.common.steps.check_ok"))} </span>${esc(c.label)}</span></li>`
    );
  }
  const box =
    c.expected || c.observed
      ? `<div class="tp-ck-box">` +
        (c.expected ? checkTextHTML(t("tests.common.steps.expected"), c.expected) : "") +
        (c.observed ? checkTextHTML(t("tests.common.steps.observed"), c.observed) : "") +
        `</div>`
      : "";
  return (
    `<li class="tp-ck tp-ck-bad${failedHere ? " tp-ck-first" : ""}"><span class="tp-ck-ic">${icoSvg("x", { size: "sm" })}</span>` +
    `<span><span class="visually-hidden">${esc(t("tests.common.steps.check_bad"))} </span>${esc(c.label)}${box}</span></li>`
  );
}

export function stepsHTML(steps: StepView[], o: StepsOptions): string {
  const items = steps.map((s, i) => {
    const ran = stepRan(s, i, o);
    const failedStep = o.failed?.step === i || (ran && Boolean(s.error));
    const error = failedStep ? (o.failed?.step === i && o.stepError ? o.stepError : s.error) : "";
    const time = o.showTimes && s.start_ms !== null ? clock(s.start_ms) : "";
    const cls = [
      "tp-st",
      i === o.current && "tp-st-on",
      !ran && !o.noVerdicts && "tp-st-off",
      failedStep && "tp-st-bad",
    ]
      .filter(Boolean)
      .join(" ");
    const button =
      `<button${attrsHTML({
        type: "button",
        class: cls,
        "data-tp-step": i,
        "aria-current": i === o.current ? "step" : undefined,
      })}>` +
      `<span class="tp-st-n">${i + 1}</span><span class="tp-st-l">${esc(s.label)}</span>` +
      `<span class="tp-st-t">${esc(time)}</span></button>`;
    const under: string[] = [];
    if (error) under.push(`<p class="tp-st-err">${esc(error)}</p>`);
    if (s.wait_cut_ms > 0)
      under.push(
        `<p class="tp-st-note">${esc(t("tests.common.steps.wait_cut", { time: seconds(s.wait_cut_ms) }))}</p>`,
      );
    if (o.shotURL && s.shot_artifact_ids.length)
      under.push(
        `<p class="tp-st-note">${s.shot_artifact_ids
          .map(
            (id) =>
              `<button${attrsHTML({ type: "button", class: "tp-linkbtn", "data-tp-shot": id })}>${esc(t("tests.common.steps.shot"))}</button>`,
          )
          .join(" ")}</p>`,
      );
    if (s.checks.length) {
      const firstBad = s.checks.findIndex((c) => c.pass === false);
      under.push(
        `<ul class="tp-cks">${s.checks
          .map((c, j) =>
            checkHTML(
              c,
              ran,
              (o.failed?.step === i && o.failed.check === j) || j === firstBad,
              o.noVerdicts,
            ),
          )
          .join("")}</ul>`,
      );
    }
    const below = under.length ? `<div class="tp-st-under">${under.join("")}</div>` : "";
    return `<li class="tp-st-item">${button}${below}</li>`;
  });
  return `<ol class="tp-steps">${items.join("")}</ol>`;
}

export interface PlayerOptions {
  videoURL: string;
  posterURL?: string;
  steps: StepView[];
  current: number;
  failedSteps: number[];
  stopAt?: number;
  label: string;
  title?: string;
}

function stepsLength(steps: StepView[]): number {
  return steps.reduce((m, s) => Math.max(m, s.end_ms ?? s.start_ms ?? 0), 0);
}

function tickAt(ms: number, total: number): string {
  const pct = total > 0 ? Math.min(100, Math.max(0, (ms / total) * 100)) : 0;
  return `--at: ${pct.toFixed(2)}%`;
}

export function ticksHTML(
  o: Pick<PlayerOptions, "steps" | "failedSteps" | "stopAt">,
  total: number,
): string {
  return o.steps
    .map((s, i) => {
      if (s.start_ms === null) return "";
      const cls = [
        "tp-tk",
        o.failedSteps.includes(i) && "tp-tk-bad",
        o.stopAt !== undefined && i > o.stopAt && "tp-tk-off",
      ]
        .filter(Boolean)
        .join(" ");
      return `<button${attrsHTML({
        type: "button",
        class: cls,
        style: tickAt(s.start_ms, total),
        "data-tp-tick": i,
        "data-tp-ms": s.start_ms,
        "aria-label": t("tests.common.player.step", { n: i + 1 }),
        title: s.label,
      })}></button>`;
    })
    .join("");
}

export function playerHTML(o: PlayerOptions): string {
  const total = stepsLength(o.steps);
  const cap = o.steps[o.current]?.label ?? "";
  const video = videoFrameHTML({
    src: o.videoURL,
    title: o.title ?? o.label,
    video: { class: "tp-video", poster: o.posterURL, "aria-label": o.label },
    play: false,
    delegated: false,
    attrs: { "data-tp-expand": "" },
  });
  return (
    `<div class="tp-player">` +
    `<div class="tp-phone">${video}</div>` +
    `<div class="tp-ctl">` +
    `<button${attrsHTML({
      type: "button",
      class: "tp-play",
      "data-tp-play": "",
      "aria-label": t("tests.common.player.play"),
    })}>${icoSvg("play", { size: "sm" })}</button>` +
    `<span class="tp-time" data-tp-time>${esc(`0:00 / ${clock(total)}`)}</span>` +
    `<div class="tp-bar2"><span class="tp-bar2-fill" data-tp-fill style="--at: 0%"></span>${ticksHTML(o, total)}</div>` +
    `</div>` +
    `<p class="tp-cap" aria-live="polite">${esc(cap)}</p>` +
    `<p class="tp-player-note">${esc(t("tests.common.player.note"))}</p>` +
    `</div>`
  );
}

// Seeking to a step's start_ms reads back a hair early: currentTime is a float in seconds, so
// 4068 ms comes back as 4.067999 s and the lookup would land on the step before.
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
  const video = host.querySelector<HTMLVideoElement>(".tp-video");
  const player = host.querySelector<HTMLElement>(".tp-player");
  let current = -1;

  const mark = (i: number) => {
    if (i === current) return;
    current = i;
    for (const b of host.querySelectorAll<HTMLElement>("[data-tp-step]")) {
      const on = Number(b.dataset.tpStep) === i;
      b.classList.toggle("tp-st-on", on);
      if (on) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    }
    const cap = host.querySelector<HTMLElement>(".tp-cap");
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
    if (fill)
      fill.style.setProperty(
        "--at",
        `${dur > 0 ? Math.min(100, (now / dur) * 100).toFixed(2) : 0}%`,
      );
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
    const playing = !video.paused;
    playBtn.innerHTML = playing
      ? `<span class="tp-pause" aria-hidden="true"></span>`
      : icoSvg("play", { size: "sm" });
    playBtn.setAttribute(
      "aria-label",
      playing ? t("tests.common.player.pause") : t("tests.common.player.play"),
    );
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
      player?.classList.toggle("tp-player-wide", wide);
      host.closest(".tp-cbody")?.classList.toggle("tp-cbody-wide", wide);
      const total = video.duration * 1000;
      if (Number.isFinite(total) && total > 0) {
        for (const tk of host.querySelectorAll<HTMLElement>("[data-tp-tick]"))
          tk.style.setProperty("--at", tickAt(Number(tk.dataset.tpMs), total).slice(6));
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

export function techHTML(o: TechOptions): string {
  const sections: string[] = [];
  if (o.findings.length) {
    const rows = o.findings
      .map(
        (f) =>
          `<li class="tp-err">${badgeHTML(findingKind(f.kind), FINDING_TONE[f.kind] ?? "neutral", { size: "sm" })}` +
          `<span class="tp-err-text">${esc(findingText(f))}</span>` +
          (f.count > 1
            ? `<span class="tp-err-n">${esc(t("tests.common.tech.times", { count: f.count }))}</span>`
            : "") +
          `</li>`,
      )
      .join("");
    sections.push(
      `<section class="tp-tech-sec"><h4>${esc(t("tests.common.tech.errors_title"))}</h4><ul class="tp-errs">${rows}</ul></section>`,
    );
  }
  const cut = o.steps.filter((s) => s.wait_cut_ms > 0);
  if (cut.length) {
    const lines = cut
      .map((s) => t("tests.common.tech.cut_at", { time: seconds(s.wait_cut_ms), n: s.index + 1 }))
      .join("; ");
    sections.push(
      `<section class="tp-tech-sec"><h4>${esc(t("tests.common.tech.times_title"))}</h4>` +
        `<p>${esc(t("tests.common.tech.cut_waits", { lines }))}</p></section>`,
    );
  }
  if (o.shots.length && o.shotURL) {
    const shotURL = o.shotURL;
    const thumbs = o.shots
      .map(
        (id, i) =>
          `<button${attrsHTML({
            type: "button",
            class: "tp-thumb",
            "data-tp-shot": id,
            "aria-label": t("tests.common.tech.shot_n", { n: i + 1 }),
          })}><img src="${esc(shotURL(id))}" alt="" loading="lazy" decoding="async"></button>`,
      )
      .join("");
    sections.push(
      `<section class="tp-tech-sec"><h4>${esc(t("tests.common.tech.shots_title"))}</h4><div class="tp-thumbs">${thumbs}</div></section>`,
    );
  }
  if (o.reportMD.trim()) {
    sections.push(
      `<section class="tp-tech-sec"><h4>${esc(t("tests.common.tech.report_title"))}</h4><div class="tp-report md">${o.md(o.reportMD)}</div></section>`,
    );
  }
  if (o.takeURL) {
    sections.push(
      `<p class="tp-tech-sec"><a${attrsHTML({
        href: o.takeURL,
        download: "",
        "data-astro-prefetch": "false",
      })}>${icoSvg("download", { size: "sm" })} ${esc(t("tests.common.tech.take"))}</a></p>`,
    );
  }
  return disclosureHTML({
    variant: "row",
    cls: "tp-tech",
    summaryHTML: `${esc(t("tests.common.tech.title"))} ${metaInlineHTML(techSummary(o), "tp-tech-sum")}`,
    bodyHTML: `<div class="tp-tech-body">${sections.join("")}</div>`,
  });
}
