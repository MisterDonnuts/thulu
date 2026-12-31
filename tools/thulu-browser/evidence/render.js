import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { t } from "../i18n.js";
import { getBrowser } from "../lib/browser.js";
import { findingsFor } from "../lib/page-findings.js";
import { requestsFor } from "../lib/requests.js";
import { profileOf, throttleContext } from "../lib/throttle.js";
import { hubFor } from "../lib/screencast-hub.js";
import { FrameCapture } from "./capture.js";
import { Director, GuardError, autoLabel } from "./director.js";
import { PageTrail } from "./page-shape.js";
import { ffmpegAvailable } from "./ffmpeg.js";
import { makeBundle, workDir } from "./bundle.js";
import { compileSteps } from "./library.js";
import { TakeError } from "./schema.js";

const MAX_CONCURRENT = Number(process.env.EVIDENCE_MAX_RENDERS || 2);

class Slots {
  #free;
  #queue = [];
  constructor(n) { this.#free = n; }
  async run(fn) {
    if (this.#free > 0) this.#free--;
    else await new Promise((r) => this.#queue.push(r));
    try { return await fn(); } finally {
      const next = this.#queue.shift();
      if (next) next(); else this.#free++;
    }
  }
}
const slots = new Slots(MAX_CONCURRENT);

function rebase(take, baseUrl) {
  return baseUrl ? new URL(baseUrl).toString().replace(/\/$/, "") : take.base_url;
}

function allowedHosts(take, baseUrls) {
  if (take.allowed_hosts?.length) return [...take.allowed_hosts, ...baseUrls.map((u) => new URL(u).host)];
  return baseUrls.map((u) => new URL(u).host);
}

export function plannedChecks(steps) {
  return steps.flatMap((s, i) => ((s.kind === "verify" && s.case) || s.kind === "a11y" ? [{ step: i, case: s.case ?? "" }] : []));
}

const SILENT = new Set(["hold", "wait_for", "wait_for_response", "script", "viewport"]);

const WAITING_AFTER_MS = 4_000;

async function watched(watcher, page, take, steps) {
  if (!watcher) return { step: () => {}, done: () => {}, end: async () => {} };
  const tell = (event, data) => { try { watcher.event(event, data); } catch {} };
  const total = steps.filter((s) => !SILENT.has(s.kind)).length;
  tell("session", { state: "attached", viewport: take.viewport, url: "" });
  tell("film", { state: "started", title: take.title, total });
  const onNav = (frame) => { if (frame === page.mainFrame()) tell("nav", { url: frame.url() }); };
  page.on("framenavigated", onNav);
  await watcher.page?.(page);
  const unsubscribe = watcher.frame
    ? await hubFor(page).subscribe({ quality: 60, onFrame: (f) => watcher.frame(f) }).catch(() => null) : null;
  let n = 0;
  let waiting = null;
  const results = {};
  const quiet = () => { clearTimeout(waiting); waiting = null; };
  return {
    step: (s, at) => {
      quiet();
      if (SILENT.has(s.kind)) return;
      tell("film_step", { index: ++n, total, label: s.label || autoLabel(s), at });
      if (s.kind !== "beat") waiting = setTimeout(() => tell("film_waiting", { at }), WAITING_AFTER_MS);
    },
    done: (s, at, ok) => {
      quiet();
      if (SILENT.has(s.kind)) return;
      results[at] = ok;
      tell("film_result", { at, ok, results: { ...results } });
    },
    end: async () => {
      quiet();
      page.off("framenavigated", onNav);
      await unsubscribe?.().catch(() => {});
      tell("film", { state: "ended" });
    },
  };
}

const GOES_ON = new Set(["verify", "a11y", "shot", "note", "beat", "hold", "viewport"]);
const MOVES = new Set(["goto", "click", "press", "select", "check", "fill", "type", "wait_for", "wait_for_response"]);

async function playOnce(take, steps, { baseUrl, badge, pace, secrets, dir, hosts, watcher }) {
  await mkdir(dir, { recursive: true });
  const browser = await getBrowser();
  const profile = profileOf(take);
  const context = await browser.newContext({
    viewport: take.viewport,
    timezoneId: take.timezone,
    locale: take.locale,
    ...(profile.color_scheme ? { colorScheme: profile.color_scheme } : {}),
  });
  try {
    const page = await context.newPage();
    const requests = requestsFor(page);
    await throttleContext(context, profile);
    findingsFor(page).ignore(take.ignore_errors ?? []);
    await Director.prepare(page, { redactCss: take.redact_css, badge });
    const capture = new FrameCapture(page, dir, { cutWaits: take.cut_waits !== false });
    await capture.start();
    const director = new Director(page, { capture, pace, baseUrl, secrets, allowedHosts: hosts });
    const trail = new PageTrail(page);
    const failures = [];
    const live = await watched(watcher, page, take, steps);
    for (const [i, step] of steps.entries()) {
      live.step(step, i);
      const judged = director.verdicts.length;
      try {
        await director.perform(step, i);
        live.done(step, i, director.verdicts.slice(judged).every((v) => v.pass !== false));
      } catch (err) {
        failures.push({ step: i, kind: step.kind, label: step.label, error: err.message.split("\n")[0] });
        live.done(step, i, false);
        if (err instanceof GuardError || !GOES_ON.has(step.kind)) break;
      } finally {
        if (MOVES.has(step.kind)) await trail.after(step, i);
      }
    }
    await live.end();
    const reel = await capture.stop();
    const planned = plannedChecks(steps);
    return { label: badge, baseUrl, reel, shots: director.shots, verdicts: director.verdicts,
      notes: director.notes, failures, planned, profile, metrics: director.metrics, findings: director.findings(),
      cutWaits: capture.cutWaits, gaps: reel.gaps, writes: requests.writes({ origins: [baseUrl, ...(hosts ?? [])] }),
      pages: trail.entries };
  } finally {
    await context.close().catch(() => {});
  }
}

export async function renderTake(take, opts) {
  const steps = compileSteps(take.steps, opts.library);
  const effects = steps.filter((s) => s.side_effect);
  if (effects.length && !opts.allowSideEffects) {
    throw new TakeError(t("errors.take_changes_data"), [
      ...effects.map((s) => `${s.kind}: ${s.label || s.target || ""}`),
      t("errors.take_changes_data_hint"),
    ]);
  }
  if (!(await ffmpegAvailable())) throw new Error(t("errors.no_ffmpeg"));

  const first = rebase(take, opts.baseUrl);
  const second = opts.compareBaseUrl ? rebase(take, opts.compareBaseUrl) : null;
  const hosts = allowedHosts(take, [first, second].filter(Boolean));
  const labels = opts.labels ?? [t("labels.before"), t("labels.after")];
  const dir = await workDir();

  try {
    return await slots.run(async () => {
      const common = { pace: opts.pace ?? 1, secrets: opts.secrets ?? {}, hosts, watcher: opts.watcher };
      const runs = [await playOnce(take, steps, { ...common, dir: path.join(dir, "a"), baseUrl: first,
        badge: second ? labels[0] : "" })];
      if (second) {
        runs.push(await playOnce(take, steps, { ...common, dir: path.join(dir, "b"), baseUrl: second, badge: labels[1] }));
      }
      return makeBundle({ title: take.title, mode: second ? "compare" : "replay", runs, take, viewport: take.viewport, dir });
    });
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}
