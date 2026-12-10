import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { t } from "../i18n.js";
import { requestsFor } from "../lib/requests.js";
import { makeBundle, workDir } from "./bundle.js";
import { FrameCapture } from "./capture.js";
import { Director, autoLabel } from "./director.js";
import { parseTake } from "./schema.js";
import { pointAt } from "./selector.js";

const ACTIONS = new Set(["click", "fill", "type", "select", "check", "press"]);
// What the live view lists as the case's steps; checks (verify, a11y) go out as `check`, and the
// staging (shots, notes, beats, waits) stays in the take without an event.
const LIVE_STEPS = new Set(["goto", "click", "fill", "type", "select", "check", "press", "hover", "scroll"]);
const CHECKS = new Set(["verify", "a11y"]);
const BOX_TIMEOUT_MS = 1_000;

export class LiveTake {
  #page;
  #dir;
  #capture;
  #director;
  #secrets;
  #chapter = 0;
  #changesData;
  #onEvent;
  #entries = [];
  #startedAt = Date.now();
  title;
  baseUrl;
  redactCss;
  profile;
  ignoreErrors;

  constructor({ page, dir, capture, director, secrets, title, baseUrl, redactCss, changesData, profile, ignoreErrors,
    onEvent }) {
    this.#page = page;
    this.#dir = dir;
    this.#capture = capture;
    this.#director = director;
    this.#secrets = secrets;
    this.#changesData = changesData;
    this.title = title;
    this.baseUrl = baseUrl;
    this.redactCss = redactCss;
    this.profile = profile;
    this.ignoreErrors = ignoreErrors;
    this.#onEvent = onEvent ?? (() => {});
  }

  /** The take's steps, without the ones dropped as detours. */
  get steps() {
    return this.#entries.filter((e) => !e.dropped).map((e) => e.step);
  }

  /** The timing of each action filmed so far. */
  get metrics() {
    return this.#director.metrics;
  }

  /**
   * @param {import('playwright').Page} page
   * @param {{ profile?: object, ignoreErrors?: string[] }} opts  profile: the session's throttling and
   *   color scheme, written into the take so a replay runs under the same conditions
   */
  static async start(page, { title, baseUrl, redactCss = [], changesData = false, profile = {}, ignoreErrors = [],
    cutWaits = true, onEvent }) {
    const origin = baseUrl || safeOrigin(page.url());
    if (!origin) throw new Error(t("errors.base_url_required"));
    const dir = await workDir();
    const frames = path.join(dir, "a");
    await mkdir(frames, { recursive: true });
    await Director.prepare(page, { redactCss });
    const capture = new FrameCapture(page, frames, { cutWaits });
    await capture.start();
    const secrets = {};
    const director = new Director(page, { capture, baseUrl: origin, secrets });
    requestsFor(page);
    const take = new LiveTake({ page, dir, capture, director, secrets, title, baseUrl: origin, redactCss, changesData,
      profile, ignoreErrors, onEvent });
    // "started" goes out before the opening step: a viewer resets its case on it.
    take.#emit("take", { state: "started", title: take.title });
    const here = page.url();
    if (safeOrigin(here)) {
      // The page the take starts on, labelled the way the live view shows it, so the saved take
      // and its replays read "Open https://…" and not a bare "goto /".
      const opening = { kind: "goto", url: here, label: autoLabel({ kind: "goto", url: here }) };
      take.#record(opening, take.#portable(opening), undefined, { opening: true });
    }
    return take;
  }

  target(ref) {
    return pointAt(this.#page, ref);
  }

  /**
   * Play a step on camera and write it into the take. A step that fails is
   * not written: the take keeps only what worked.
   * @param {object} step  ready to play; a fill with `secret` names the secret
   * @param {string} [secretValue]  the secret's value, held only while typing
   */
  async perform(step, secretValue) {
    if (step.kind === "fill" && step.secret) this.#secrets[step.secret] = secretValue ?? "";
    const index = this.#reopens(step)?.index ?? this.#entries.length + 1;
    const live = LIVE_STEPS.has(step.kind) || CHECKS.has(step.kind);
    if (live) {
      this.#emit("step_start", { index, kind: step.kind, label: step.label || autoLabel(step),
        box: await this.#box(step.target), in_take: true });
    }
    try {
      const produced = await this.#director.perform(step, this.#chapter++);
      this.#record(step, this.#portable(step), produced);
      return produced;
    } catch (err) {
      if (live) this.#emit("step_failed", { index, error: String(err?.message ?? err).split("\n")[0] });
      throw err;
    } finally {
      if (step.secret) delete this.#secrets[step.secret];
    }
  }

  /**
   * Strike a step out as a detour: the live view crosses it out and the take (and every replay)
   * leaves it out.
   * @returns {{ index: number, label: string }}
   */
  dropStep(index, reason = "") {
    const entry = this.#entries.find((e) => e.index === Number(index));
    if (!entry) throw new Error(t("errors.drop_step_out_of_range", { index, count: this.#entries.length }));
    if (!entry.dropped) {
      entry.dropped = true;
      if (entry.live) entry.live.dropped = true;
      this.#emit("step_dropped", { index: entry.index, reason: String(reason || "") });
    }
    return { index: entry.index, label: entry.label };
  }

  /** The take as the live view rebuilds it after a (re)connect. */
  snapshot() {
    return {
      title: this.title,
      base_url: this.baseUrl,
      steps: this.#entries.filter((e) => e.type === "step").map((e) => ({ ...e.live })),
      checks: this.#entries.filter((e) => e.type === "check").map((e) => ({ ...e.live })),
    };
  }

  /** Every step and check filmed so far, dropped ones included, for evidence_recording. */
  entries() {
    return this.#entries.map((e) => ({ index: e.index, type: e.type, label: e.label, dropped: e.dropped,
      ...(e.type === "check" ? { pass: e.live.pass } : {}) }));
  }

  #emit(name, data) {
    try {
      this.#onEvent(name, data);
    } catch {}
  }

  async #box(target) {
    if (!target) return null;
    try {
      const box = await this.#page.locator(target).first().boundingBox({ timeout: BOX_TIMEOUT_MS });
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    } catch {
      return null;
    }
  }

  // The opening step when `step` opens the same page again before anything else was filmed: the
  // agent navigated to the page the take already started on. That is one step, not two.
  #reopens(step) {
    const [only, ...rest] = this.#entries;
    if (step.kind !== "goto" || rest.length || !only?.opening || only.dropped) return null;
    return this.#portable(step).url === only.step.url ? only : null;
  }

  #record(step, portable, produced, { opening = false } = {}) {
    const label = step.label || autoLabel(step) || "";
    const at = new Date().toISOString();
    const again = opening ? null : this.#reopens(step);
    if (again) {
      // Keep the opening's place and take the agent's words for it.
      again.opening = false;
      again.label = label;
      again.step = { ...portable, label };
      again.live = { ...again.live, label, at };
      this.#emit("step", { ...again.live });
      return;
    }
    const index = this.#entries.length + 1;
    const entry = { index, step: portable, label, dropped: false, type: "", live: null, opening };
    if (CHECKS.has(step.kind)) {
      const v = produced ?? {};
      const before = this.#entries.findLast((e) => e.type === "step" && !e.dropped);
      entry.type = "check";
      entry.live = { index, step: before ? before.index : null,
        label: step.label || (v.named ? v.label : v.case || v.label) || label, expected: v.expected ?? step.expected ?? "",
        observed: v.observed ?? "", pass: Boolean(v.pass), measured: Boolean(v.measured) };
      entry.label = entry.live.label;
    } else if (LIVE_STEPS.has(step.kind)) {
      entry.type = "step";
      const valued = !step.secret && ["fill", "type", "select"].includes(step.kind) && step.value !== undefined;
      entry.live = { index, kind: step.kind, label, ...(step.target ? { target: step.target } : {}),
        ...(step.kind === "goto" ? { url: step.url } : {}), ...(step.secret ? { secret: step.secret } : {}),
        ...(valued ? { value: String(step.value) } : {}), ...(portable.side_effect ? { side_effect: true } : {}),
        dropped: false, by: "agent", at };
    }
    this.#entries.push(entry);
    if (entry.type) this.#emit(entry.type, { ...entry.live });
  }

  #portable(step) {
    if (this.#changesData && ACTIONS.has(step.kind)) step = { ...step, side_effect: true };
    if (step.kind !== "goto") return step;
    try {
      const u = new URL(step.url, this.baseUrl);
      if (u.origin === new URL(this.baseUrl).origin) return { ...step, url: `${u.pathname}${u.search}${u.hash}` };
    } catch {}
    return step;
  }

  toJSON() {
    const vp = this.#page.viewportSize() || { width: 1440, height: 900 };
    return {
      version: 1,
      title: this.title,
      base_url: this.baseUrl,
      viewport: vp,
      ...(this.redactCss.length ? { redact_css: this.redactCss } : {}),
      ...this.profile,
      ...(this.ignoreErrors.length ? { ignore_errors: this.ignoreErrors } : {}),
      ...(this.#capture.cutWaits ? {} : { cut_waits: false }),
      steps: this.steps,
    };
  }

  /** The HTTP writes the page sent to the take's origin since the take started. */
  writes() {
    return requestsFor(this.#page).writes({ origins: [this.baseUrl], since: this.#startedAt });
  }

  async finish() {
    const reel = await this.#capture.stop();
    const take = this.steps.length ? parseTake(this.toJSON()) : null;
    const run = {
      baseUrl: this.baseUrl, reel, shots: this.#director.shots, verdicts: this.#director.verdicts,
      notes: this.#director.notes, failures: [], profile: this.profile, metrics: this.#director.metrics,
      findings: this.#director.findings(), cutWaits: this.#capture.cutWaits, gaps: reel.gaps, writes: this.writes(),
    };
    return makeBundle({ title: this.title, mode: "live", runs: [run], take,
      viewport: this.#page.viewportSize() || { width: 1440, height: 900 }, dir: this.#dir });
  }

  async discard() {
    await this.#capture.stop().catch(() => {});
    await rm(this.#dir, { recursive: true, force: true });
  }
}

function safeOrigin(url) {
  try {
    const u = new URL(url);
    return ["http:", "https:"].includes(u.protocol) ? u.origin : "";
  } catch {
    return "";
  }
}
