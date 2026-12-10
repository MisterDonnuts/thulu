// The large video viewer: every inline video in a task (markdown, Pruebas results) and on the
// Pruebas pages is a button that opens the video in a big modal with native controls, and, when the
// steps of the recording are known, a list of them beside it. Playback carries over both ways: the
// viewer starts where the inline video stands, and closing leaves the inline video paused where the
// viewer stopped.

import { t } from "../i18n";
import { clockLabel } from "./evidence-view";
import { buttonHTML } from "./ui/button";
import { attrsHTML, esc } from "./ui/dom";
import { icoSvg } from "./ui/icon";
import { bindModal, modalEl } from "./ui/modal";

export interface VideoChapter {
  // Seconds into the video.
  start: number;
  title: string;
}

export interface VideoFrameOptions {
  src: string;
  // What the viewer's head reads: a file name, or the test case.
  title: string;
  // Classes on the button that wraps the video, besides vv-frame.
  cls?: string;
  // Attributes of the <video> itself (class, poster, aria-label...).
  video?: Record<string, string | boolean | undefined>;
  // <track> elements to put inside the video, already escaped.
  tracksHTML?: string;
  // The round play glyph in the middle; off where the page draws its own play button.
  play?: boolean;
  // Attributes on the button: data-* hooks of the page.
  attrs?: Record<string, string | boolean | undefined>;
  // Opened by the delegated listener (default), or by the page's own handler.
  delegated?: boolean;
}

// The inline video, wrapped in a button: a click anywhere on it, Enter or Space opens the viewer.
// The video has no controls (a click must not toggle play) and takes no pointer events.
export function videoFrameHTML(o: VideoFrameOptions): string {
  installVideoViewer();
  const title = o.title.trim() || t("lib.video_viewer.untitled");
  const label = t("lib.video_viewer.expand_named", { name: title });
  const btn = {
    type: "button",
    class: ["vv-frame", o.cls].filter(Boolean).join(" "),
    "data-vv": o.delegated === false ? undefined : "",
    "data-vv-title": title,
    "aria-label": label,
    title: label,
    ...o.attrs,
  };
  const video = {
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
  const expand = `<span class="vv-expand" aria-hidden="true">${icoSvg("maximize", { size: "sm" })}<span>${esc(t("lib.video_viewer.expand"))}</span></span>`;
  return `<button${attrsHTML(btn)}><video${attrsHTML(video)}>${o.tracksHTML ?? ""}</video>${play}${expand}</button>`;
}

// ---------- pure helpers ----------

// The chapter a time falls in: the last one that starts at or before it (a hair of slack, since
// currentTime reads a seek back a fraction early).
export function chapterAt(chapters: readonly VideoChapter[], sec: number): number {
  let at = -1;
  chapters.forEach((c, i) => {
    if (c.start <= sec + 0.001) at = i;
  });
  return at;
}

// A VTT track's cues as chapters, in time order, without empty titles.
export function chaptersFromCues(
  cues: ArrayLike<{ startTime: number; text?: string }> | null | undefined,
): VideoChapter[] {
  const out: VideoChapter[] = [];
  for (const c of Array.from(cues ?? [])) {
    const title = (c.text ?? "").replace(/<[^>]*>/g, "").trim();
    if (title && Number.isFinite(c.startTime)) out.push({ start: c.startTime, title });
  }
  return out.sort((a, b) => a.start - b.start);
}

// Where the inline video should stand after the viewer closes: the viewer's time once it knows
// the video, else where it was asked to start (a close before the metadata loads keeps the start).
export function resumeTime(
  viewer: { readyState: number; currentTime: number },
  start: number,
): number {
  const now = viewer.readyState >= 1 ? viewer.currentTime : start;
  return Number.isFinite(now) && now >= 0 ? now : 0;
}

// ---------- the viewer ----------

export interface OpenVideoOptions {
  src: string;
  title: string;
  // The inline video it opens from: paused while the viewer plays, and left where the viewer
  // stopped.
  source?: HTMLVideoElement | null;
  // Seconds to start at; the inline video's time when absent.
  at?: number;
  // The steps of the recording; read from the video's VTT track when absent.
  chapters?: VideoChapter[];
  // Where focus goes back on close.
  opener?: HTMLElement | null;
  // The inline frames that prev/next walk, and this one's place among them.
  set?: HTMLElement[];
  index?: number;
}

interface ViewerDom {
  overlay: HTMLElement;
  box: HTMLElement;
  body: HTMLElement;
  video: HTMLVideoElement;
  title: HTMLElement;
  count: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  steps: HTMLOListElement;
  modal: ReturnType<typeof bindModal>;
}

interface ViewerState {
  src: string;
  source: HTMLVideoElement | null;
  start: number;
  chapters: VideoChapter[];
  opener: HTMLElement | null;
  set: HTMLElement[];
  index: number;
  current: number;
}

const ID = "video-viewer";
let dom: ViewerDom | null = null;
let state: ViewerState | null = null;
let installed = false;

function viewerDom(): ViewerDom {
  if (dom?.overlay.isConnected) return dom;
  // A router swap replaced the body: build it again.
  dom = null;
  const nav = (dir: "prev" | "next") =>
    buttonHTML({
      label: dir === "prev" ? t("lib.video_viewer.previous") : t("lib.video_viewer.next"),
      icon: dir === "prev" ? "chevron-left" : "chevron-right",
      iconOnly: true,
      attrs: { "data-vv-nav": dir },
    });
  const overlay = modalEl({
    id: ID,
    title: "",
    variant: "viewer",
    cls: "vv",
    closable: true,
    bodyClass: "vv-body",
    headHTML: `<span class="vv-count" data-vv-count></span>${nav("prev")}${nav("next")}`,
    bodyHTML:
      `<div class="vv-stage"><video class="vv-video" controls playsinline preload="auto" tabindex="0"></video></div>` +
      `<ol class="vv-steps" data-vv-steps aria-label="${esc(t("lib.video_viewer.steps"))}" hidden></ol>`,
  });
  overlay.classList.add("vv-overlay");
  const q = <T extends HTMLElement>(sel: string): T => {
    const el = overlay.querySelector<T>(sel);
    if (!el) throw new Error(`video viewer: no ${sel}`); // i18n-ignore a programming error
    return el;
  };
  const modal = bindModal(overlay, { onClose: () => afterClose() });
  const d: ViewerDom = {
    overlay,
    box: q(".modal"),
    body: q(".vv-body"),
    video: q<HTMLVideoElement>(".vv-video"),
    title: q(`#${ID}-title`),
    count: q("[data-vv-count]"),
    prev: q<HTMLButtonElement>('[data-vv-nav="prev"]'),
    next: q<HTMLButtonElement>('[data-vv-nav="next"]'),
    steps: q<HTMLOListElement>("[data-vv-steps]"),
    modal,
  };
  overlay.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    const nav = el.closest<HTMLElement>("[data-vv-nav]");
    if (nav) return void step(nav.dataset.vvNav === "prev" ? -1 : 1);
    const at = el.closest<HTMLElement>("[data-vv-at]");
    if (at) seekVideoViewer(Number(at.dataset.vvAt));
  });
  // Keys stay in the viewer: the page's shortcuts (and its Escape cascade) must not act behind it.
  overlay.addEventListener("keydown", (e) => {
    if (!modal.isOpen()) return;
    e.stopPropagation();
    // On the video the arrows seek (native controls); elsewhere they walk the set.
    const onVideo = e.target === d.video;
    if (!onVideo && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      if (state && state.set.length > 1) {
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
      }
    }
  });
  d.video.addEventListener("loadedmetadata", () => {
    if (state && state.start > 0) d.video.currentTime = state.start;
  });
  d.video.addEventListener("timeupdate", () => paintCurrent());
  dom = d;
  return d;
}

function lockScroll(on: boolean) {
  const root = document.documentElement;
  if (on) {
    const gutter = window.innerWidth - root.clientWidth;
    root.style.setProperty("--vv-gutter", `${Math.max(0, gutter)}px`);
    root.classList.add("vv-lock");
  } else {
    root.classList.remove("vv-lock");
    root.style.removeProperty("--vv-gutter");
  }
}

// The inline video to hand the time back to: the one it opened from, or, when the page drew its
// list again meanwhile, the inline video now playing the same file.
function liveSource(s: ViewerState): HTMLVideoElement | null {
  if (s.source?.isConnected) return s.source;
  if (!s.source) return null;
  return (
    [...document.querySelectorAll<HTMLVideoElement>(".vv-frame video")].find(
      (v) => v.getAttribute("src") === s.src,
    ) ?? null
  );
}

// Hands the viewer's time back to the inline video, paused there.
function handBack(d: ViewerDom, s: ViewerState) {
  const time = resumeTime(d.video, s.start);
  const src = liveSource(s);
  if (src) {
    src.pause();
    try {
      src.currentTime = time;
    } catch {
      // A video with no metadata yet takes the time when it loads; nothing to keep otherwise.
    }
  }
}

// Stops playback and unloads the file, so no audio or download goes on after the viewer.
function unload(d: ViewerDom) {
  d.video.pause();
  d.video.removeAttribute("src");
  d.video.querySelectorAll("track").forEach((tr) => tr.remove());
  d.video.load();
}

function afterClose() {
  const d = dom;
  const s = state;
  state = null;
  if (!d) return;
  if (s) handBack(d, s);
  unload(d);
  lockScroll(false);
  const back = s?.opener?.isConnected
    ? s.opener
    : s
      ? (liveSource(s)?.closest<HTMLElement>(".vv-frame") ?? null)
      : null;
  back?.focus({ preventScroll: true });
}

function renderChapters(d: ViewerDom, chapters: VideoChapter[]) {
  if (state) state.chapters = chapters;
  d.steps.hidden = chapters.length === 0;
  d.body.classList.toggle("vv-has-steps", chapters.length > 0);
  d.steps.innerHTML = chapters
    .map((c, i) => {
      const clock = clockLabel(c.start);
      return `<li><button${attrsHTML({
        type: "button",
        class: "vv-step",
        "data-vv-at": String(c.start),
        "data-vv-i": String(i),
        "aria-label": t("lib.video_viewer.seek_to", { at: clock, step: c.title }),
      })}><span class="vv-step-t">${esc(clock)}</span><span class="vv-step-l">${esc(c.title)}</span></button></li>`;
    })
    .join("");
  if (state) state.current = -1;
  paintCurrent();
}

// Marks the step playing now and keeps it in sight inside the list (not scrollIntoView, which
// would also scroll the page behind).
function paintCurrent() {
  const d = dom;
  const s = state;
  if (!d || !s?.chapters.length) return;
  const i = chapterAt(s.chapters, d.video.currentTime);
  if (i === s.current) return;
  s.current = i;
  for (const b of d.steps.querySelectorAll<HTMLElement>("[data-vv-i]")) {
    const on = Number(b.dataset.vvI) === i;
    b.classList.toggle("vv-step-on", on);
    if (on) {
      b.setAttribute("aria-current", "step");
      const list = d.steps;
      const top = b.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + b.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = Math.max(0, top - list.clientHeight / 3);
    } else b.removeAttribute("aria-current");
  }
}

// Copies the inline video's tracks and, when no steps were given, reads them from the first one
// once it loads.
function loadTracks(d: ViewerDom, source: HTMLVideoElement | null, wantChapters: boolean) {
  const tracks = source ? [...source.querySelectorAll("track")] : [];
  tracks.forEach((tr, i) => {
    const copy = tr.cloneNode() as HTMLTrackElement;
    d.video.appendChild(copy);
    if (i !== 0 || !wantChapters) return;
    const src = state?.src;
    // Missing in test DOMs.
    const track = copy.track as TextTrack | undefined;
    copy.addEventListener("load", () => {
      if (state?.src !== src) return;
      renderChapters(d, chaptersFromCues(track?.cues));
    });
    // A track that is not showing never loads its cues.
    if (track?.mode === "disabled") track.mode = "hidden";
  });
}

// play() refuses without a gesture on some browsers and is missing in test DOMs: the person then
// presses play.
function playQuietly(v: HTMLVideoElement) {
  try {
    const p = v.play() as Promise<void> | undefined;
    p?.catch(() => undefined);
  } catch {
    // Not playing is fine: the controls are there.
  }
}

export function isVideoViewerOpen(): boolean {
  return !!dom && !!state && dom.modal.isOpen();
}

export function openVideoViewer(o: OpenVideoOptions): void {
  installVideoViewer();
  const d = viewerDom();
  const wasOpen = isVideoViewerOpen();
  if (wasOpen && state) {
    // Walking the set: the video left behind keeps where it stopped.
    handBack(d, state);
    unload(d);
  }
  const source = o.source ?? null;
  const start = Math.max(0, o.at ?? source?.currentTime ?? 0);
  source?.pause();
  state = {
    src: o.src,
    source,
    start,
    chapters: [],
    opener: wasOpen ? (state?.opener ?? null) : (o.opener ?? null),
    set: o.set ?? [],
    index: o.index ?? 0,
    current: -1,
  };
  d.title.textContent = o.title || t("lib.video_viewer.untitled");
  const many = state.set.length > 1;
  d.count.hidden = !many;
  d.prev.hidden = !many;
  d.next.hidden = !many;
  d.count.textContent = many ? `${state.index + 1} / ${state.set.length}` : "";
  d.prev.disabled = state.index <= 0;
  d.next.disabled = state.index >= state.set.length - 1;
  d.video.src = o.src;
  loadTracks(d, source, !o.chapters);
  renderChapters(d, o.chapters ?? []);
  if (start > 0 && d.video.readyState >= 1) d.video.currentTime = start;
  playQuietly(d.video);
  if (!wasOpen) {
    lockScroll(true);
    d.modal.open();
    // After openModal's own focus: the video, so Space and the arrows drive playback.
    requestAnimationFrame(() => {
      if (state) d.video.focus({ preventScroll: true });
    });
  }
}

// Seeks the open viewer; false when it is closed.
export function seekVideoViewer(sec: number): boolean {
  if (!isVideoViewerOpen() || !dom || !Number.isFinite(sec)) return false;
  const v = dom.video;
  if (v.readyState >= 1) v.currentTime = Math.max(0, sec);
  else if (state) state.start = Math.max(0, sec);
  paintCurrent();
  return true;
}

export function closeVideoViewer(): void {
  if (isVideoViewerOpen()) dom?.modal.close();
}

// The frames prev/next walk from this one: the other videos of the same comment or body.
function setOf(frame: HTMLElement): HTMLElement[] {
  const group = frame.closest("[data-vv-group], .md");
  if (!group) return [frame];
  return [...group.querySelectorAll<HTMLElement>(".vv-frame[data-vv]")];
}

// Opens the viewer from an inline frame (a .vv-frame), at a time when given. When the viewer is
// already showing that video, it seeks instead.
export function openVideoFrame(
  frame: HTMLElement | null | undefined,
  at?: number,
  chapters?: VideoChapter[],
): boolean {
  const source = frame?.querySelector<HTMLVideoElement>("video");
  const src = source?.getAttribute("src");
  if (!frame || !source || !src) return false;
  if (isVideoViewerOpen() && state?.src === src) {
    if (at !== undefined) seekVideoViewer(at);
    return true;
  }
  const set = setOf(frame);
  openVideoViewer({
    src,
    title: frame.dataset.vvTitle ?? "",
    source,
    at,
    chapters,
    opener: frame,
    set,
    index: Math.max(0, set.indexOf(frame)),
  });
  return true;
}

function step(delta: number) {
  const s = state;
  if (!s) return;
  const i = s.index + delta;
  if (i < 0 || i >= s.set.length || !s.set[i].isConnected) return;
  const next = s.set[i];
  openVideoFrame(next);
}

// One delegated listener for every frame the builder writes, on any page. Installed on first use.
export function installVideoViewer(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("click", (e) => {
    const frame =
      e.target instanceof Element ? e.target.closest<HTMLElement>(".vv-frame[data-vv]") : null;
    if (!frame) return;
    e.preventDefault();
    openVideoFrame(frame);
  });
  // Escape closes the viewer before any page cascade sees it: behind it may sit the task drawer,
  // which the same key would close.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !isVideoViewerOpen()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeVideoViewer();
    },
    true,
  );
}
