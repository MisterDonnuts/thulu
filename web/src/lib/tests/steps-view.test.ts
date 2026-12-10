// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { StepView } from "../tests-api";
import {
  bandHTML,
  bindPlayer,
  CHECK_TEXT_CLAMP,
  checkTextHTML,
  clock,
  metaHTML,
  playerChapters,
  playerHTML,
  stepAt,
  stepsHTML,
  techHTML,
  techSummary,
} from "./steps-view";
import { closeVideoViewer, isVideoViewerOpen } from "../video-viewer";

describe("bandHTML", () => {
  it("writes the tone, the icon, the title and the meta", () => {
    expect(
      bandHTML({ tone: "ok", icon: "check", title: "Passed today 03:00", meta: "Staging" }),
    ).toBe(
      '<section class="tp-band tp-band-ok"><span class="tp-band-ic" aria-hidden="true"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '<div class="tp-band-main"><div class="tp-band-head"><h2 class="tp-band-title">Passed today 03:00</h2><p class="tp-meta">Staging</p></div></div></section>',
    );
  });

  it("draws a glyph, meta parts as spans, a body, extra markup and actions", () => {
    const html = bandHTML({
      tone: "accent",
      icon: "≈",
      title: "Looks like EV-4",
      meta: "",
      metaParts: ["Staging", "Nightly", "", "48 s"],
      titleTag: "h3",
      bodyHTML: "<p>b</p>",
      extraHTML: "<div>x</div>",
      actionsHTML: "<button>a</button>",
    });
    expect(html).toContain('<span class="tp-band-glyph">≈</span>');
    expect(html).toContain('<h3 class="tp-band-title">');
    expect(html).toContain(
      '<p class="tp-meta"><span>Staging</span><span>Nightly</span><span>48 s</span></p>',
    );
    expect(html).toContain(
      '<div class="tp-band-body"><p>b</p></div><div>x</div><div class="tp-band-actions"><button>a</button></div>',
    );
  });

  it("escapes the title and the meta", () => {
    expect(bandHTML({ tone: "danger", icon: "x", title: "<b>", meta: "<i>" })).not.toMatch(
      /<b>|<i>/,
    );
    expect(metaHTML(["<a>"])).toBe('<p class="tp-meta"><span>&lt;a&gt;</span></p>');
  });
});

describe("steps, player and technical details", () => {
  const step = (i: number, extra: Partial<StepView> = {}): StepView => ({
    index: i,
    kind: "click",
    label: `Step ${i + 1}`,
    start_ms: i * 9000,
    end_ms: i * 9000 + 8000,
    wait_cut_ms: 0,
    shot_artifact_ids: [],
    ran: true,
    error: "",
    checks: [],
    ...extra,
  });

  it("writes clock times and finds the step at a time", () => {
    expect(clock(9500)).toBe("0:09");
    expect(clock(65000)).toBe("1:05");
    const steps = [step(0), step(1), step(2, { start_ms: null })];
    expect(stepAt(steps, 0)).toBe(0);
    expect(stepAt(steps, 9100)).toBe(1);
    expect(stepAt(steps, 99999)).toBe(1);
  });

  it("finds a step its own seek lands a float hair before", () => {
    const steps = [step(0, { start_ms: 0 }), step(1, { start_ms: 4068 })];
    // video.currentTime = 4.068 reads back 4.067999.
    expect(stepAt(steps, 4.067999 * 1000)).toBe(1);
    expect(stepAt(steps, 4060)).toBe(0);
  });

  it("keeps the clicked step after the seek's timeupdate", () => {
    const steps = [
      step(0, { start_ms: 0 }),
      step(1, { start_ms: 4068 }),
      step(2, { start_ms: 4068 }),
    ];
    const host = document.createElement("div");
    host.innerHTML = playerHTML({ videoURL: "/v", steps, current: 0, failedSteps: [], label: "V" });
    host.insertAdjacentHTML("beforeend", stepsHTML(steps, { current: 0, showTimes: true }));
    document.body.append(host);
    const video = host.querySelector<HTMLVideoElement>(".tp-video");
    if (!video) throw new Error("no video");
    let now = 0;
    Object.defineProperty(video, "currentTime", {
      get: () => now,
      set: (v: number) => {
        // What Chrome reports back after a seek to 4.068.
        now = Math.floor(v * 1e6 - 1) / 1e6;
      },
    });
    bindPlayer(host, steps, new AbortController().signal, () => undefined);
    const cap = () => host.querySelector(".tp-cap")?.textContent;
    for (const i of [1, 2]) {
      host.querySelector<HTMLElement>(`[data-tp-step="${i}"]`)?.click();
      expect(cap()).toBe(`Step ${i + 1}`);
      video.dispatchEvent(new Event("timeupdate"));
      expect(cap()).toBe(`Step ${i + 1}`);
      expect(host.querySelector(".tp-st-on")?.getAttribute("data-tp-step")).toBe(String(i));
    }
    host.remove();
  });

  it("marks the current, the failed and the not-ran steps", () => {
    const html = stepsHTML(
      [step(0), step(1, { error: "Button not found" }), step(2, { ran: false })],
      { current: 0, showTimes: true },
    );
    expect(html).toContain('class="tp-st tp-st-on"');
    expect(html).toContain("tp-st-bad");
    expect(html).toContain("Button not found");
    expect(html).toContain("tp-st-off");
    expect(html).toContain("0:09");
    expect(stepsHTML([step(0)], { current: 0, showTimes: false })).not.toContain("0:00");
  });

  it("leaves a check without a verdict unmarked when no run says how it went", () => {
    const check = {
      label: "See the URL",
      expected: "",
      observed: "",
      pass: null,
      measured: false,
      metric: "",
      value: null,
    };
    const steps = [step(0, { ran: false, checks: [check] })];
    expect(stepsHTML(steps, { current: 0, showTimes: false })).toContain("not reached");
    const quiet = stepsHTML(steps, { current: 0, showTimes: false, noVerdicts: true });
    expect(quiet).not.toContain("not reached");
    expect(quiet).toContain("tp-ck-none");
  });

  it("folds a long Vio behind Show all and leaves a short one as it is", () => {
    expect(checkTextHTML("Saw", "The toolbar shows the avatar")).toBe(
      "<p><b>Saw</b> The toolbar shows the avatar</p>",
    );
    const d = document.createElement("div");
    const page = "Example Domain. ".repeat(40);
    d.innerHTML = checkTextHTML("Saw", page);
    expect(page.length).toBeGreaterThan(CHECK_TEXT_CLAMP);
    expect(d.querySelector(".tp-ck-long > p")?.textContent).toBe(`Saw ${page}`);
    const more = d.querySelector<HTMLDetailsElement>(".tp-ck-long > details.tp-ck-more");
    expect(more?.open).toBe(false);
    expect(more?.querySelector(".tp-ck-more-open")?.textContent).toBe("Show all");
    expect(more?.querySelector(".tp-ck-more-close")?.textContent).toBe("Show less");
  });

  it("keeps the caption out of the video frame", () => {
    const d = document.createElement("div");
    d.innerHTML = playerHTML({
      videoURL: "/v",
      steps: [step(0)],
      current: 0,
      failedSteps: [],
      label: "Video",
    });
    expect(d.querySelector(".tp-phone .tp-cap")).toBeNull();
    expect(d.querySelector(".tp-player > .tp-cap")?.textContent).toBe("Step 1");
  });

  it("draws a one-letter icon from the sprite", () => {
    expect(bandHTML({ tone: "danger", icon: "x", title: "t", meta: "" })).toContain(
      '<use href="#i-x"/>',
    );
  });

  it("draws one tick per timed step, failed ones in danger", () => {
    const html = playerHTML({
      videoURL: "/v",
      steps: [step(0), step(1), step(2, { start_ms: null })],
      current: 0,
      failedSteps: [1],
      label: "Video",
    });
    expect(html.match(/data-tp-tick=/g)).toHaveLength(2);
    expect(html).toContain("tp-tk tp-tk-bad");
    expect(html).not.toContain(" controls");
    expect(html).toContain("Video of this run");
  });

  it("opens the large viewer from the video, at its time, with the timed steps beside it", () => {
    const steps = [
      step(0, { start_ms: 0 }),
      step(1, { start_ms: 9000 }),
      step(2, { start_ms: null }),
    ];
    expect(playerChapters(steps)).toEqual([
      { start: 0, title: "Step 1" },
      { start: 9, title: "Step 2" },
    ]);
    const host = document.createElement("div");
    host.innerHTML = playerHTML({
      videoURL: "/v",
      steps,
      current: 0,
      failedSteps: [],
      label: "V",
      title: "EV-2 · Tip",
    });
    document.body.append(host);
    const frame = host.querySelector<HTMLElement>(".tp-phone > button.vv-frame[data-tp-expand]");
    if (!frame) throw new Error("no frame");
    // The page's own handler opens it (with the steps), not the delegated one.
    expect(frame.hasAttribute("data-vv")).toBe(false);
    expect(frame.querySelector(".vv-play")).toBeNull();
    const inline = frame.querySelector<HTMLVideoElement>("video.tp-video");
    if (!inline) throw new Error("no video");
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    bindPlayer(host, steps, new AbortController().signal, () => undefined);
    frame.click();
    expect(isVideoViewerOpen()).toBe(true);
    const overlay = document.getElementById("video-viewer");
    expect(overlay?.querySelector("#video-viewer-title")?.textContent).toBe("EV-2 · Tip");
    expect([...(overlay?.querySelectorAll(".vv-step-l") ?? [])].map((e) => e.textContent)).toEqual([
      "Step 1",
      "Step 2",
    ]);
    expect(pause).toHaveBeenCalled();
    closeVideoViewer();
    expect(isVideoViewerOpen()).toBe(false);
    play.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    host.remove();
  });

  it("sums up the technical details", () => {
    expect(techSummary({ findings: [], shots: [], reportMD: "" })).toEqual(["no page errors"]);
    expect(
      techSummary({
        findings: [{ kind: "console", text: "x", url: "", status: 0, count: 27, steps: [] }],
        shots: ["s1"],
        reportMD: "ok",
      }),
    ).toEqual(["27 page errors", "1 screenshot", "agent report"]);
    const html = techHTML({
      findings: [
        { kind: "http", text: "", url: "/manifest.webmanifest", status: 404, count: 3, steps: [] },
      ],
      steps: [step(0, { wait_cut_ms: 2400 })],
      shots: [],
      reportMD: "",
      takeURL: "/t",
      md: (s) => s,
    });
    expect(html).toContain("404 /manifest.webmanifest");
    expect(html).toContain("×3");
    expect(html).toContain("Download the take (JSON)");
    expect(html).toContain("in step 1");
  });
});
