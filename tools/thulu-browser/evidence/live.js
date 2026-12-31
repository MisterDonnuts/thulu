import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { t } from "../i18n.js";
import { dialogsSince, stopDialogs } from "../lib/dialogs.js";
import { iconOf, turning } from "../lib/icon.js";
import { openedUrl, requestsFor } from "../lib/requests.js";
import { makeBundle, workDir } from "./bundle.js";
import { FrameCapture } from "./capture.js";
import { Director, autoLabel } from "./director.js";
import { parseTake } from "./schema.js";
import { identity, pointAt, stableSelectors } from "./selector.js";

const ACTIONS = new Set(["click", "fill", "type", "select", "check", "press"]);

export function movedTo(before, after) {
  try {
    const a = new URL(before);
    const b = new URL(after);
    if (a.origin !== b.origin) return null;
    const here = (u) => `${u.pathname}${/^#!?\//.test(u.hash) ? u.hash : ""}`;
    return here(a) === here(b) ? null : here(b);
  } catch {
    return null;
  }
}
const LIVE_STEPS = new Set(["goto", "click", "fill", "type", "select", "check", "press", "hover", "scroll", "use"]);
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
  #hosts = null;
  #strayed = new Set();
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

  allowHosts(hosts) {
    this.#hosts = new Set([new URL(this.baseUrl).host, ...hosts].map((h) => String(h).toLowerCase()));
  }

  strayHost(url) {
    if (!this.#hosts) return "";
    let u;
    try { u = new URL(url); } catch { return ""; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const host = u.host.toLowerCase();
    if (this.#hosts.has(host) || this.#hosts.has(u.hostname.toLowerCase()) || this.#strayed.has(host)) return "";
    this.#strayed.add(host);
    return u.hostname;
  }

  get steps() {
    return this.#entries.filter((e) => !e.dropped).map((e) => e.step);
  }

  get metrics() {
    return this.#director.metrics;
  }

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
    take.#emit("take", { state: "started", title: take.title });
    const here = await openedUrl(page);
    if (safeOrigin(here)) {
      const opening = { kind: "goto", url: here, label: autoLabel({ kind: "goto", url: here }) };
      take.#record(opening, take.#portable(opening), undefined, { opening: true });
    }
    return take;
  }

  async alternates(selector) {
    try {
      const handle = await this.#page.$(selector);
      if (!handle) return { alt: [] };
      const alt = (await stableSelectors(this.#page, handle, 3)).filter((s) => s !== selector).slice(0, 2);
      return { alt, who: await handle.evaluate(identity), shows: turning(await handle.evaluate(iconOf)) };
    } catch {
      return { alt: [] };
    }
  }

  target(ref) {
    return pointAt(this.#page, ref);
  }

  async perform(step, secretValue) {
    if (step.kind === "fill" && step.secret) this.#secrets[step.secret] = secretValue ?? "";
    const index = this.#reopens(step)?.index ?? this.#entries.length + 1;
    const live = LIVE_STEPS.has(step.kind) || CHECKS.has(step.kind);
    if (live) {
      this.#emit("step_start", { index, kind: step.kind, label: step.label || autoLabel(step),
        box: await this.#box(step.target), in_take: true });
    }
    try {
      const before = this.#page.url();
      const startedAt = Date.now();
      const produced = await this.#director.perform(step, this.#chapter++);
      const arrived = ["click", "press"].includes(step.kind) ? movedTo(before, this.#page.url()) : null;
      const [asked] = ["click", "press"].includes(step.kind) ? dialogsSince(this.#page, startedAt) : [];
      const { dialog: _plan, ...kept } = this.#portable(step);
      const portable = { ...kept, ...(arrived ? { expect_url: arrived } : {}), ...(asked ? { dialog: { accept: asked.accept, ...(asked.text !== undefined ? { text: asked.text } : {}) } } : {}) };
      this.#record(step, portable, produced);
      return produced;
    } catch (err) {
      if (live) this.#emit("step_failed", { index, error: String(err?.message ?? err).split("\n")[0] });
      throw err;
    } finally {
      if (step.secret) delete this.#secrets[step.secret];
    }
  }

  async performFlow(use, steps) {
    const index = this.#entries.length + 1;
    const label = use.label || autoLabel(use);
    this.#emit("step_start", { index, kind: "use", label, box: null, in_take: true });
    try {
      for (const step of steps) await this.#director.perform(step, this.#chapter++);
    } catch (err) {
      this.#emit("step_failed", { index, error: String(err?.message ?? err).split("\n")[0] });
      throw err;
    }
    this.#record(use, this.#portable(use), undefined);
  }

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

  snapshot() {
    return {
      title: this.title,
      base_url: this.baseUrl,
      steps: this.#entries.filter((e) => e.type === "step").map((e) => ({ ...e.live })),
      checks: this.#entries.filter((e) => e.type === "check").map((e) => ({ ...e.live })),
    };
  }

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
        ...(step.kind === "goto" ? { url: step.url } : {}), ...(step.kind === "use" ? { flow: step.flow } : {}),
        ...(step.secret ? { secret: step.secret } : {}),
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

  writes() {
    return requestsFor(this.#page).writes({ origins: [this.baseUrl], since: this.#startedAt });
  }

  async finish() {
    stopDialogs(this.#page);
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
    stopDialogs(this.#page);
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
