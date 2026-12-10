// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../i18n";
import {
  chapterAt,
  chaptersFromCues,
  closeVideoViewer,
  isVideoViewerOpen,
  openVideoFrame,
  resumeTime,
  seekVideoViewer,
  videoFrameHTML,
} from "./video-viewer";

// jsdom has no media playback: a video keeps a time, a paused flag and a readyState we set.
interface FakeMedia {
  time: number;
  paused: boolean;
  ready: number;
}
const media = new WeakMap<HTMLMediaElement, FakeMedia>();
function fake(v: HTMLMediaElement): FakeMedia {
  let m = media.get(v);
  if (!m) {
    m = { time: 0, paused: true, ready: 0 };
    media.set(v, m);
  }
  return m;
}

beforeEach(() => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 0;
  });
  const proto = HTMLMediaElement.prototype;
  Object.defineProperty(proto, "currentTime", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return fake(this).time;
    },
    set(this: HTMLMediaElement, v: number) {
      fake(this).time = v;
    },
  });
  Object.defineProperty(proto, "paused", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return fake(this).paused;
    },
  });
  Object.defineProperty(proto, "readyState", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return fake(this).ready;
    },
  });
  vi.spyOn(proto, "play").mockImplementation(function (this: HTMLMediaElement) {
    fake(this).paused = false;
    return Promise.resolve();
  });
  vi.spyOn(proto, "pause").mockImplementation(function (this: HTMLMediaElement) {
    fake(this).paused = true;
  });
  vi.spyOn(proto, "load").mockImplementation(() => undefined);
});

afterEach(() => {
  closeVideoViewer();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function must<T>(x: T | null | undefined): T {
  if (x === null || x === undefined) throw new Error("missing");
  return x;
}

function mount(html: string): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = html;
  document.body.append(box);
  return box;
}

function frame(src = "/v.webm", title = "run.webm", extra = ""): string {
  return videoFrameHTML({ src, title, tracksHTML: extra });
}

function viewer() {
  const overlay = must(document.getElementById("video-viewer"));
  return {
    overlay,
    video: must(overlay.querySelector<HTMLVideoElement>(".vv-video")),
    title: must(overlay.querySelector("#video-viewer-title")).textContent,
    steps: [...overlay.querySelectorAll<HTMLElement>(".vv-step")],
  };
}

describe("videoFrameHTML", () => {
  it("wraps a video without controls in a button that names it and says Expand", () => {
    const box = mount(frame("/v.webm", "run.webm", '<track kind="subtitles" src="/s.vtt">'));
    const btn = must(box.querySelector<HTMLButtonElement>("button.vv-frame"));
    expect(btn.type).toBe("button");
    expect(btn.hasAttribute("data-vv")).toBe(true);
    expect(btn.dataset.vvTitle).toBe("run.webm");
    expect(btn.getAttribute("aria-label")).toBe(
      t("lib.video_viewer.expand_named", { name: "run.webm" }),
    );
    const video = must(btn.querySelector("video"));
    expect(video.getAttribute("src")).toBe("/v.webm");
    expect(video.hasAttribute("controls")).toBe(false);
    expect(video.getAttribute("tabindex")).toBe("-1");
    expect(video.querySelector("track")?.getAttribute("src")).toBe("/s.vtt");
    expect(btn.querySelector(".vv-expand")?.textContent).toBe(t("lib.video_viewer.expand"));
    expect(btn.querySelector(".vv-play")).not.toBeNull();
  });

  it("falls back to a generic title, and leaves out the play glyph and the hook on request", () => {
    const box = mount(videoFrameHTML({ src: "/v", title: " ", play: false, delegated: false }));
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    expect(btn.dataset.vvTitle).toBe(t("lib.video_viewer.untitled"));
    expect(btn.hasAttribute("data-vv")).toBe(false);
    expect(btn.querySelector(".vv-play")).toBeNull();
  });
});

describe("pure helpers", () => {
  const chapters = [
    { start: 0, title: "Open" },
    { start: 4.068, title: "Type" },
    { start: 9, title: "Check" },
  ];

  it("finds the chapter a time falls in, with a hair of slack for a seek", () => {
    expect(chapterAt(chapters, 0)).toBe(0);
    expect(chapterAt(chapters, 4.067999)).toBe(1);
    expect(chapterAt(chapters, 8.9)).toBe(1);
    expect(chapterAt(chapters, 30)).toBe(2);
    expect(chapterAt([], 3)).toBe(-1);
  });

  it("reads chapters from VTT cues, in order, without tags or empty ones", () => {
    expect(
      chaptersFromCues([
        { startTime: 5, text: "<b>Second</b>" },
        { startTime: 1, text: "First" },
        { startTime: 7, text: "  " },
      ]),
    ).toEqual([
      { start: 1, title: "First" },
      { start: 5, title: "Second" },
    ]);
    expect(chaptersFromCues(null)).toEqual([]);
  });

  it("hands back the viewer's time once it knows the video, else the start", () => {
    expect(resumeTime({ readyState: 1, currentTime: 12.5 }, 3)).toBe(12.5);
    expect(resumeTime({ readyState: 0, currentTime: 0 }, 3)).toBe(3);
  });
});

describe("the viewer", () => {
  it("opens on a click, from where the inline video stands, and pauses the inline one", () => {
    const box = mount(frame());
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    const inline = must(btn.querySelector("video"));
    inline.currentTime = 7;
    void inline.play();
    btn.focus();
    btn.click();
    expect(isVideoViewerOpen()).toBe(true);
    const v = viewer();
    expect(v.overlay.classList.contains("open")).toBe(true);
    expect(v.overlay.classList.contains("vv-overlay")).toBe(true);
    expect(v.title).toBe("run.webm");
    expect(v.video.getAttribute("src")).toBe("/v.webm");
    expect(v.video.hasAttribute("controls")).toBe(true);
    expect(v.video.paused).toBe(false);
    expect(inline.paused).toBe(true);
    // The start lands once the metadata loads.
    fake(v.video).ready = 1;
    v.video.dispatchEvent(new Event("loadedmetadata"));
    expect(v.video.currentTime).toBe(7);
    expect(document.documentElement.classList.contains("vv-lock")).toBe(true);
    expect(document.activeElement).toBe(v.video);
  });

  it("closes on Escape before the page sees it, leaves the inline video paused where it stopped and gives focus back", () => {
    const box = mount(frame());
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    const inline = must(btn.querySelector("video"));
    btn.focus();
    btn.click();
    const v = viewer();
    fake(v.video).ready = 1;
    v.video.currentTime = 21.5;
    const page = vi.fn();
    document.addEventListener("keydown", page);
    v.video.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.removeEventListener("keydown", page);
    expect(page).not.toHaveBeenCalled();
    expect(isVideoViewerOpen()).toBe(false);
    expect(inline.currentTime).toBe(21.5);
    expect(inline.paused).toBe(true);
    // The viewer stops and lets go of the file: no audio after close.
    expect(v.video.paused).toBe(true);
    expect(v.video.hasAttribute("src")).toBe(false);
    expect(document.documentElement.classList.contains("vv-lock")).toBe(false);
    expect(document.activeElement).toBe(btn);
  });

  it("closes on a backdrop click and on the X, not on a click inside", () => {
    const box = mount(frame());
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    btn.click();
    const v = viewer();
    v.video.click();
    expect(isVideoViewerOpen()).toBe(true);
    v.overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(isVideoViewerOpen()).toBe(false);
    btn.click();
    must(v.overlay.querySelector<HTMLElement>("[data-modal-close]")).click();
    expect(isVideoViewerOpen()).toBe(false);
  });

  it("keeps a close before the metadata at the time it opened at", () => {
    const box = mount(frame());
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    const inline = must(btn.querySelector("video"));
    openVideoFrame(btn, 41);
    closeVideoViewer();
    expect(inline.currentTime).toBe(41);
  });

  it("opens at a given time and, when already open on that video, seeks", () => {
    const box = mount(frame());
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    expect(openVideoFrame(btn, 12)).toBe(true);
    const v = viewer();
    fake(v.video).ready = 1;
    expect(openVideoFrame(btn, 30)).toBe(true);
    expect(v.video.currentTime).toBe(30);
    expect(seekVideoViewer(5)).toBe(true);
    expect(v.video.currentTime).toBe(5);
    closeVideoViewer();
    expect(seekVideoViewer(5)).toBe(false);
    expect(openVideoFrame(null)).toBe(false);
  });

  it("lists the steps it is given, seeks on a click and marks the one playing", () => {
    const box = mount(videoFrameHTML({ src: "/v", title: "EV-2", delegated: false }));
    const btn = must(box.querySelector<HTMLElement>(".vv-frame"));
    openVideoFrame(btn, undefined, [
      { start: 0, title: "Open the app" },
      { start: 9, title: "Type 100" },
    ]);
    const v = viewer();
    expect(v.steps.map((s) => s.textContent)).toEqual(["0:00Open the app", "0:09Type 100"]);
    expect(must(v.overlay.querySelector(".vv-body")).classList.contains("vv-has-steps")).toBe(true);
    expect(v.steps[0].classList.contains("vv-step-on")).toBe(true);
    fake(v.video).ready = 1;
    v.steps[1].click();
    expect(v.video.currentTime).toBe(9);
    expect(v.steps[1].getAttribute("aria-current")).toBe("step");
    v.video.currentTime = 2;
    v.video.dispatchEvent(new Event("timeupdate"));
    expect(v.steps[0].classList.contains("vv-step-on")).toBe(true);
    expect(v.steps[1].classList.contains("vv-step-on")).toBe(false);
  });

  it("shows no list for a video with no steps", () => {
    const box = mount(frame());
    must(box.querySelector<HTMLElement>(".vv-frame")).click();
    const overlay = must(document.getElementById("video-viewer"));
    expect(must(overlay.querySelector<HTMLElement>(".vv-steps")).hidden).toBe(true);
    expect(must(overlay.querySelector(".vv-body")).classList.contains("vv-has-steps")).toBe(false);
  });

  it("copies the inline video's subtitles track into the viewer", () => {
    const box = mount(frame("/v", "x", '<track kind="subtitles" default src="/s.vtt">'));
    must(box.querySelector<HTMLElement>(".vv-frame")).click();
    expect(viewer().video.querySelector("track")?.getAttribute("src")).toBe("/s.vtt");
    closeVideoViewer();
    expect(viewer().video.querySelector("track")).toBeNull();
  });

  it("walks the videos of one comment with prev and next, each keeping its own time", () => {
    const box = mount(`<div class="md">${frame("/a", "a.mp4")}${frame("/b", "b.mp4")}</div>`);
    const [a] = [...box.querySelectorAll<HTMLElement>(".vv-frame")];
    a.click();
    const v = viewer();
    const count = must(v.overlay.querySelector<HTMLElement>(".vv-count"));
    const prev = must(v.overlay.querySelector<HTMLButtonElement>('[data-vv-nav="prev"]'));
    const next = must(v.overlay.querySelector<HTMLButtonElement>('[data-vv-nav="next"]'));
    expect(count.textContent).toBe("1 / 2");
    expect(prev.disabled).toBe(true);
    fake(v.video).ready = 1;
    v.video.currentTime = 3;
    next.click();
    expect(viewer().title).toBe("b.mp4");
    expect(v.video.getAttribute("src")).toBe("/b");
    expect(count.textContent).toBe("2 / 2");
    expect(must(a.querySelector("video")).currentTime).toBe(3);
    // The arrows walk too, when focus is not on the video.
    prev.focus();
    prev.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(viewer().title).toBe("a.mp4");
    closeVideoViewer();
    // Focus goes back to the frame that first opened it.
    expect(document.activeElement).toBe(a);
  });

  it("hides prev and next for a single video", () => {
    const box = mount(frame());
    must(box.querySelector<HTMLElement>(".vv-frame")).click();
    const overlay = must(document.getElementById("video-viewer"));
    expect(must(overlay.querySelector<HTMLElement>('[data-vv-nav="next"]')).hidden).toBe(true);
    expect(must(overlay.querySelector<HTMLElement>(".vv-count")).hidden).toBe(true);
  });

  it("keeps the page's keys from acting behind it", () => {
    const box = mount(frame());
    must(box.querySelector<HTMLElement>(".vv-frame")).click();
    const page = vi.fn();
    document.addEventListener("keydown", page);
    viewer().video.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true }));
    document.removeEventListener("keydown", page);
    expect(page).not.toHaveBeenCalled();
  });

  it("hands the time to the inline video the page drew again while it was open", () => {
    const box = mount(frame("/v", "x"));
    must(box.querySelector<HTMLElement>(".vv-frame")).click();
    const v = viewer();
    fake(v.video).ready = 1;
    v.video.currentTime = 8;
    box.innerHTML = frame("/v", "x");
    closeVideoViewer();
    const fresh = must(box.querySelector<HTMLElement>(".vv-frame"));
    expect(must(fresh.querySelector("video")).currentTime).toBe(8);
    expect(document.activeElement).toBe(fresh);
  });
});
