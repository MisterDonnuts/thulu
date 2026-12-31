import { t } from "../i18n.js";
import { a11yExpected, a11yObserved, scanA11y } from "../lib/a11y.js";
import { iconOf, turning } from "../lib/icon.js";
import { findingsFor } from "../lib/page-findings.js";
import { answerDialogs, dialogsSince, planDialogs } from "../lib/dialogs.js";
import { scrollMain } from "../lib/dom.js";
import { formatMetric, NET_QUIET_MS, perfFor } from "../lib/perf.js";
import { sameValue } from "../lib/same-value.js";
import { judge } from "./checks.js";
import { identity } from "./selector.js";
import { pathMatches, pathOf } from "./page-path.js";
import { cinemaCall, drawAnnotation, installCinema, removeAnnotation } from "./overlays.js";

const TIMING = {
  travel: 460,
  beforeAct: 180,
  afterAct: 380,
  afterNav: 450,
  shotHold: 2_200,
  verdictHold: 1_800,
  noteHold: 1_400,
  scroll: 650,
  stamp: 900,
};
const ACTION_TIMEOUT_MS = 15_000;
const NAV_TIMEOUT_MS = 45_000;
const SETTLE_TIMEOUT_MS = 8_000;
const SPOT_WAIT_MS = 3_000;
const ARRIVE_TIMEOUT_MS = 10_000;
const HEAL_AFTER_MS = 5_000;
const TURN_TIMEOUT_MS = 10_000;
const STAMP_MS = 1_500;

function appWait(perf, t0, startedAt) {
  const until = perf?.capped ? perf.response_ms : perf?.settled_ms;
  return typeof until === "number" ? t0 + until - startedAt : 0;
}

const afterIdle = (_out, startedAt) => Math.max(0, Date.now() - startedAt - NET_QUIET_MS);

const checkWait = (v, startedAt) => (v?.pass && v.measured && !v.metric ? Date.now() - startedAt : 0);

export class GuardError extends Error {}

export class NotApplicableError extends GuardError {}

const PAUSES = new Set(["beat", "hold"]);
const ACTS = new Set(["click", "check", "select", "hover", "fill", "type"]);

const SET_WHOLE = new Set(["date", "time", "datetime-local", "month", "week", "color", "range"]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function autoLabel(step) {
  const what = describeTarget(step.target);
  switch (step.kind) {
    case "goto": return t("text.auto_open", { url: step.url });
    case "click": return t("text.auto_click", { target: what });
    case "fill": return t("text.auto_fill", { target: what });
    case "type": return t("text.auto_type", { target: what });
    case "select": return t("text.auto_select", { value: step.value, target: what });
    case "check":
      return step.checked === false ? t("text.auto_uncheck", { target: what }) : t("text.auto_check", { target: what });
    case "hover": return t("text.auto_hover", { target: what });
    case "press": return t("text.auto_press", { key: step.key });
    case "scroll":
      return step.target ? t("text.auto_scroll_to", { target: what }) : t("text.auto_scroll", { direction: step.direction });
    case "shot": return step.shot.title || step.shot.name;
    case "verify": return t("text.auto_verify", { case: step.case });
    case "note": return step.text;
    case "use": return t("text.auto_use", { flow: step.flow });
    case "a11y": return step.case ? t("text.auto_a11y_case", { case: step.case }) : t("text.auto_a11y");
    default: return "";
  }
}

function describeTarget(target = "") {
  const m = /name="((?:[^"\\]|\\.)*)"/.exec(target) || /^text="((?:[^"\\]|\\.)*)"$/.exec(target);
  if (m) return `"${m[1]}"`;
  return target.length > 48 ? `${target.slice(0, 45)}…` : target;
}

export class Director {
  #page;
  #capture;
  #pace;
  #baseUrl;
  #secrets;
  #allowedHosts;
  #violation = null;
  #guarding = null;
  #chapter = null;
  #cursor = null;
  #responses = [];
  #prevStepStart = 0;
  #stepStart = 0;
  #perf;
  #findings;
  #lastAction;
  #windows = [];

  shots = [];
  verdicts = [];
  notes = [];
  metrics = [];
  #opener = null;

  constructor(page, opts) {
    this.#page = page;
    this.#capture = opts.capture;
    this.#pace = opts.pace ?? 1;
    this.#baseUrl = opts.baseUrl;
    this.#secrets = opts.secrets ?? {};
    this.#allowedHosts = opts.allowedHosts ? new Set(opts.allowedHosts.map((h) => h.toLowerCase())) : null;
    this.#perf = perfFor(page);
    this.#findings = findingsFor(page);
    this.#lastAction = opts.lastAction ?? (() => null);
    answerDialogs(page);

    page.on("response", (r) => {
      this.#responses.push({ url: r.url(), t: Date.now() });
      if (this.#responses.length > 500) this.#responses.splice(0, 250);
    });
    if (this.#allowedHosts) {
      this.#guarding = page.route("**/*", (route) => this.#guard(route));
      page.on("framenavigated", (frame) => {
        if (frame !== page.mainFrame()) return;
        if (!this.#hostAllowed(frame.url())) this.#violation = frame.url();
      });
    }
  }

  #guard(route) {
    const req = route.request();
    let mainFrame = false;
    try { mainFrame = req.isNavigationRequest() && req.frame() === this.#page.mainFrame(); } catch {}
    if (mainFrame && !this.#hostAllowed(req.url())) {
      this.#violation = req.url();
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  }

  static async prepare(page, { redactCss = [], badge = "" } = {}) {
    const opts = { redactCss, badge };
    await page.context().addInitScript(installCinema, opts);
    await page.evaluate(installCinema, opts).catch(() => {});
    if (badge) await page.evaluate(cinemaCall, ["badge", [badge]]).catch(() => {});
  }

  #hostAllowed(url) {
    let u;
    try { u = new URL(url); } catch { return true; }
    if (!["http:", "https:"].includes(u.protocol)) return true;
    return this.#allowedHosts.has(u.host.toLowerCase()) || this.#allowedHosts.has(u.hostname.toLowerCase());
  }

  #ms(base) {
    return Math.round(base * this.#pace);
  }

  async #cinema(method, ...args) {
    await this.#page.evaluate(cinemaCall, [method, args]).catch(() => {});
  }

  async #hold(base) {
    await sleep(this.#ms(base));
  }

  #loc(target) {
    return this.#page.locator(target).first();
  }

  async #settle() {
    await this.#capture.idle(() => this.#perf.quiet(SETTLE_TIMEOUT_MS), { reason: "settle", waited: afterIdle });
  }

  async #film(index, label, fn) {
    return this.#capture.film(index, label, async () => {
      await this.#stampCut();
      return fn();
    });
  }

  async #stampCut() {
    const cut = this.#capture.takeCut();
    if (!cut) return;
    await this.#cinema("stamp", t("text.wait_cut", { wait: formatMetric("response", cut) }), this.#ms(STAMP_MS));
    await this.#hold(TIMING.stamp);
  }

  async #timedIdle(index, label, step, timer) {
    await this.#capture.idle(() => this.#timed(index, label, step, timer),
      { reason: "settle", waited: (perf, startedAt) => appWait(perf, timer.t0, startedAt) });
  }

  #watchWrites() {
    const seen = { wrote: false, sent: false };
    const site = (u) => { try { return new URL(u).hostname.split(".").slice(-2).join("."); } catch { return ""; } };
    const home = site(this.#page.url());
    const on = (req) => {
      if (site(req.url()) !== home) return;
      const read = ["GET", "HEAD", "OPTIONS"].includes(req.method());
      const file = ["image", "stylesheet", "font", "script", "media", "manifest"].includes(req.resourceType())
        || /\.(?:m?js|css|wasm|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|map)(?:\?|$)/i.test(req.url());
      if (!read || !file) seen.wrote = true;
      if (!read) seen.sent = true;
    };
    this.#page.on("request", on);
    seen.stop = () => this.#page.off("request", on);
    return seen;
  }

  async #markDom() {
    await this.#page.evaluate(() => {
      window.__thuluDom = 0;
      if (window.__thuluDomObs) return;
      const ours = (n) => Boolean((n?.nodeType === 1 ? n : n?.parentElement)?.closest?.("octopus-cinema, octopus-annotation"));
      window.__thuluDomObs = new MutationObserver((list) => {
        for (const m of list) {
          const nodes = [...m.addedNodes, ...m.removedNodes];
          if (ours(m.target) || (m.type === "childList" && nodes.length && nodes.every(ours))) continue;
          window.__thuluDom += 1;
        }
      });
      window.__thuluDomObs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    }).catch(() => {});
  }

  async #domMoved() {
    return this.#page.evaluate(() => (window.__thuluDom ?? 1) > 0).catch(() => true);
  }

  async #arrive(expected, again = null) {
    const [path, hash = ""] = expected.split("#");
    const want = path.split("/");
    const same = (u) => {
      const got = u.pathname.split("/");
      return got.length === want.length && got.every((seg, i) => seg === want[i] || (/\d/.test(seg) && /\d/.test(want[i])))
        && (/^#!?\//.test(u.hash) ? u.hash.replace(/^#/, "") : "") === hash;
    };
    const wait = (ms) => this.#capture.idle(() => this.#page.waitForURL(same, { timeout: ms, waitUntil: "commit" }), { reason: "wait" });
    try {
      await wait(again ? HEAL_AFTER_MS : ARRIVE_TIMEOUT_MS);
      return;
    } catch {
      if (again && (await again())) {
        const ok = await wait(ARRIVE_TIMEOUT_MS).then(() => true, () => false);
        if (ok) return;
      } else if (again) {
        const ok = await wait(ARRIVE_TIMEOUT_MS - HEAL_AFTER_MS).then(() => true, () => false);
        if (ok) return;
      }
    }
    throw new Error(t("errors.step_did_not_arrive", { expected, url: this.#page.url() }));
  }

  async #heal(step, index) {
    const loc = this.#page.locator(step.target);
    const fine = await this.#capture.idle(async () => {
      await loc.first().waitFor({ state: "attached", timeout: HEAL_AFTER_MS });
      return (await loc.count()) === 1;
    }, { reason: "wait" }).catch(() => false);
    if (fine) return step;
    for (const alt of step.alt) {
      const other = this.#page.locator(alt);
      if ((await other.count().catch(() => 0)) !== 1 || !(await other.isVisible().catch(() => false))) continue;
      if (step.who && (await other.evaluate(identity).catch(() => "")) !== step.who) continue;
      this.notes.push({ step: index, level: "step", text: t("text.target_healed", { from: step.target, to: alt }) });
      return { ...step, target: alt };
    }
    return step;
  }

  async #turned(step, index) {
    const now = () => this.#loc(step.target).evaluate(iconOf, undefined, { timeout: 1_000 }).then(turning, () => "");
    const ok = await this.#capture.idle(async () => {
      for (const until = Date.now() + TURN_TIMEOUT_MS; Date.now() < until; await sleep(150)) {
        if ((await now()) === step.shows) return true;
      }
      return false;
    }, { reason: "wait" });
    if (!ok) this.notes.push({ step: index, level: "step", text: t("text.target_not_turned", { target: step.target, icon: step.shows }) });
  }

  async #reopen(opener, step, index, film) {
    const onTop = (loc) => loc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = el.getRootNode().elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && (hit === el || el.contains(hit)));
    }, undefined, { timeout: 1_000 }).catch(() => false);
    const usable = async (target, kind, timeout) => {
      const loc = this.#loc(target);
      for (const until = Date.now() + timeout; ;) {
        const left = Math.max(1, until - Date.now());
        const trial = ["click", "check"].includes(kind) ? loc.click({ trial: true, timeout: left }) : loc.hover({ trial: true, timeout: left });
        if ((await trial.then(() => true, () => false)) && (await onTop(loc))) return true;
        if (Date.now() >= until) return false;
        await sleep(250);
      }
    };
    if (await this.#capture.idle(() => usable(step.target, step.kind, HEAL_AFTER_MS), { reason: "wait" })) return;
    if (!(await usable(opener.target, opener.kind, 1_000))) return;
    this.notes.push({ step: index, level: "step", text: t("text.opener_repeated", { target: opener.target, next: step.target }) });
    await film(async () => {
      const point = await this.#approach(opener.target);
      if (point) await this.#cinema("pulse", point.x, point.y);
      await this.#act(opener);
      await this.#cinema("clear");
    });
    await this.#settle();
  }

  async #shows(target) {
    return this.#capture.idle(() => this.#loc(target).waitFor({ state: "visible", timeout: HEAL_AFTER_MS }).then(() => true), { reason: "wait" })
      .catch(() => false);
  }

  async #approach(target) {
    const loc = this.#loc(target);
    await this.#capture.idle(async () => {
      await loc.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
      await loc.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS }).catch(() => {});
      await loc.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = el.getRootNode().elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2);
        if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) el.scrollIntoView({ block: "center", inline: "center" });
      }).catch(() => {});
    }, { reason: "wait" });
    await this.#stampCut();
    const box = await loc.boundingBox();
    if (!box) return null;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await this.#cinema("moveTo", point.x, point.y, this.#cursor);
    await this.#cinema("highlight", box);
    this.#cursor = point;
    await this.#hold(TIMING.travel);
    return point;
  }

  async perform(step, index) {
    await this.#guarding;
    planDialogs(this.#page, step.dialog ?? null);
    const opened = Date.now();
    try {
      return await this.#perform(step, index);
    } finally {
      for (const url of this.#perf.takeStalled()) {
        this.notes.push({ step: index, level: "step", text: t("text.stopped_waiting", { url: url.slice(0, 160) }) });
      }
      planDialogs(this.#page, null);
      for (const d of dialogsSince(this.#page, opened)) {
        const said = { type: d.type, message: d.message };
        this.notes.push({ step: index, level: "step", text: d.accept ? t("text.dialog_accepted", said) : t("text.dialog_dismissed", said) });
      }
    }
  }

  async #perform(step, index) {
    if (this.#violation) throw new GuardError(t("errors.navigation_left_hosts", { url: this.#violation }));
    if (step.recovers && !(await this.#shows(step.target))) {
      this.notes.push({ step: index, level: "step", text: t("text.recovery_skipped", { target: step.target }) });
      return undefined;
    }
    this.#prevStepStart = this.#stepStart;
    this.#stepStart = Date.now();
    let label = step.label || autoLabel(step);
    if (PAUSES.has(step.kind) && !step.label && this.#chapter) ({ index, label } = this.#chapter);
    else this.#chapter = { index, label };
    this.#windows.push({ step: index, start: this.#stepStart });
    await this.#perf.ready;
    if (label) await this.#cinema("caption", label);
    this.#capture.begin?.(index, label);
    const film = (fn) => this.#film(index, label, fn);
    const opener = this.#opener;
    this.#opener = null;

    if (opener && ACTS.has(step.kind) && step.target) await this.#reopen(opener, step, index, film);
    if (step.target && step.alt?.length && !step.secret) step = await this.#heal(step, index);
    if (step.shows) await this.#turned(step, index);
    let produced;
    switch (step.kind) {
      case "goto": {
        const url = new URL(step.url, this.#baseUrl || this.#page.url()).toString();
        if (this.#allowedHosts && !this.#hostAllowed(url)) throw new GuardError(t("errors.goto_outside_hosts", { url }));
        await this.#capture.idle(async () => {
          const timer = this.#perf.begin();
          await this.#page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
          await this.#perf.quiet(SETTLE_TIMEOUT_MS);
          if (step.wait_for) await this.#loc(step.wait_for).waitFor({ state: "visible", timeout: NAV_TIMEOUT_MS });
          return { perf: await this.#timed(index, label, step, timer), t0: timer.t0 };
        }, { reason: "nav", waited: (r, startedAt) => appWait(r.perf, r.t0, startedAt) });
        this.#cursor = null;
        if (label) await this.#cinema("caption", label);
        await film(() => this.#hold(TIMING.afterNav));
        break;
      }
      case "click":
      case "check":
      case "select":
      case "hover": {
        let timer;
        const from = this.#page.url();
        const writes = this.#watchWrites();
        try {
          await film(async () => {
            const point = await this.#approach(step.target);
            await this.#hold(TIMING.beforeAct);
            if (point && step.kind !== "hover") await this.#cinema("pulse", point.x, point.y);
            timer = this.#perf.begin();
            if (step.kind === "click") await this.#markDom();
            await this.#act(step);
            await this.#hold(TIMING.afterAct / 2);
            await this.#cinema("clear");
          });
          await this.#timedIdle(index, label, step, timer);
          await this.#settle();
          const again = step.kind === "click" && (async () => {
            if (writes.wrote || this.#page.url() !== from || (await this.#domMoved()) || !(await this.#shows(step.target))) return false;
            this.notes.push({ step: index, level: "step", text: t("text.click_repeated", { target: step.target }) });
            await this.#act(step);
            await this.#settle();
            return true;
          });
          if (step.expect_url) await this.#arrive(step.expect_url, again);
          else if (step.kind === "click" && !writes.sent && this.#page.url() === from) this.#opener = step;
        } finally {
          writes.stop();
        }
        await film(() => this.#hold(TIMING.afterAct));
        break;
      }
      case "fill":
      case "type": {
        let timer;
        await film(async () => {
          await this.#approach(step.target);
          await this.#typeInto(step);
          timer = this.#perf.begin();
          await this.#cinema("clear");
          await this.#hold(TIMING.afterAct);
        });
        await this.#timedIdle(index, label, step, timer);
        break;
      }
      case "press": {
        let timer;
        await film(async () => {
          if (step.target) {
            await this.#approach(step.target);
            timer = this.#perf.begin();
            await this.#loc(step.target).press(step.key, { timeout: ACTION_TIMEOUT_MS });
            await this.#cinema("clear");
          } else {
            timer = this.#perf.begin();
            await this.#page.keyboard.press(step.key);
          }
        });
        await this.#timedIdle(index, label, step, timer);
        if (step.key === "Enter") await this.#settle();
        if (step.expect_url) await this.#arrive(step.expect_url);
        await film(() => this.#hold(TIMING.afterAct));
        break;
      }
      case "scroll": {
        await film(async () => {
          if (step.target) {
            await this.#loc(step.target).scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS });
          } else {
            await this.#page.evaluate(scrollMain, { direction: step.direction ?? "down", amount: step.amount ?? 500 });
          }
          await this.#hold(TIMING.scroll);
        });
        break;
      }
      case "wait_for":
        await this.#capture.idle(() => this.#loc(step.target).waitFor({ state: step.state ?? "visible",
          timeout: step.timeout_ms ?? ACTION_TIMEOUT_MS }), { reason: "wait" });
        break;
      case "wait_for_response":
        await this.#capture.idle(() => this.#waitForResponse(step), { reason: "wait" });
        break;
      case "hold":
        await this.#capture.idle(() => sleep(step.ms));
        break;
      case "beat":
        await film(async () => {
          await this.#cinema("beat", this.#ms(step.ms));
          await this.#hold(step.ms);
        });
        break;
      case "viewport":
        await this.#page.setViewportSize({ width: step.width, height: step.height });
        await film(() => this.#hold(TIMING.afterNav));
        break;
      case "shot":
        produced = await this.#shot(step, index, label);
        break;
      case "verify":
        produced = await this.#verify(step, index, label);
        break;
      case "a11y":
        produced = await this.#a11y(step, index, label);
        break;
      case "note":
        this.notes.push({ step: index, level: step.level ?? "step", text: step.text });
        await film(async () => {
          await this.#cinema("beat", this.#ms(TIMING.noteHold));
          await this.#hold(TIMING.noteHold);
        });
        break;
      case "script":
        await this.#capture.idle(() => this.#page.evaluate(step.code));
        break;
      case "precondition": {
        const page = pathOf(this.#page.url());
        if (!pathMatches(step.path, page)) {
          throw new NotApplicableError(t("errors.flow_not_applicable", { flow: step.flow, path: step.path, page: page || this.#page.url() }));
        }
        break;
      }
      default:
        throw new Error(t("errors.step_not_playable", { kind: step.kind }));
    }
    if (this.#violation) throw new GuardError(t("errors.navigation_left_hosts", { url: this.#violation }));
    return produced;
  }

  async #timed(index, label, step, timer) {
    const perf = await timer.end();
    this.metrics.push({ step: index, label, kind: step.kind, ...perf });
    return perf;
  }

  findings() {
    return this.#findings.group(this.#windows).findings;
  }

  async #act(step) {
    const loc = this.#loc(step.target);
    const opts = { timeout: ACTION_TIMEOUT_MS };
    if (step.kind === "click") return loc.click(opts);
    if (step.kind === "hover") return loc.hover(opts);
    if (step.kind === "select") return loc.selectOption(step.value, opts);
    return step.checked === false ? loc.uncheck(opts) : loc.check(opts);
  }

  async #typeInto(step) {
    const loc = this.#loc(step.target);
    const value = step.kind === "fill" && step.secret ? this.#secret(step.secret) : step.value;
    if (step.kind === "fill" && step.secret) this.#findings.protect(value);
    const inputType = await loc.evaluate((el) => (el instanceof HTMLInputElement ? el.type : "")).catch(() => "");
    if (SET_WHOLE.has(inputType)) {
      await loc.fill(value, { timeout: ACTION_TIMEOUT_MS });
      return;
    }
    const delay = step.delay_ms ?? Math.max(8, Math.min(55, Math.floor(1_500 / Math.max(1, value.length))));
    if (step.kind === "fill") await loc.fill("", { timeout: ACTION_TIMEOUT_MS });
    else if (step.click !== false) await loc.click({ timeout: ACTION_TIMEOUT_MS });
    await loc.pressSequentially(value, { delay: this.#ms(delay), timeout: ACTION_TIMEOUT_MS });
    if (step.kind === "fill") await this.#settleValue(loc, value);
  }

  async #settleValue(loc, value) {
    const now = await loc.inputValue({ timeout: 1000 }).catch(() => null);
    if (now === null || sameValue(now, value)) return;
    await loc.fill(value, { timeout: ACTION_TIMEOUT_MS });
  }

  #secret(name) {
    if (!Object.hasOwn(this.#secrets, name)) throw new Error(t("errors.secret_missing", { name }));
    return this.#secrets[name];
  }

  async #waitForResponse(step) {
    const seen = this.#responses.some((r) => r.t >= this.#prevStepStart && r.url.includes(step.url_part));
    if (seen) return;
    await this.#page.waitForResponse((r) => r.url().includes(step.url_part), {
      timeout: step.timeout_ms ?? ACTION_TIMEOUT_MS,
    });
  }

  async #boxes(targets, all) {
    const out = [];
    for (const t of targets) {
      const locs = all ? await this.#page.locator(t).all().catch(() => []) : [this.#loc(t)];
      for (const l of locs.slice(0, 20)) {
        const b = await l.boundingBox().catch(() => null);
        if (b) out.push(b);
      }
    }
    return out;
  }

  async #shot(step, index, label) {
    const spec = step.shot;
    const spots = spec.spotlight ?? [];
    const missing = [];
    await this.#capture.idle(async () => {
      for (const s of spots) {
        await this.#loc(s.target).waitFor({ state: "visible", timeout: spec.wait_ms ?? SPOT_WAIT_MS })
          .catch(() => missing.push(s.target));
      }
      const first = spots.find((s) => !missing.includes(s.target));
      if (first) await this.#loc(first.target).scrollIntoViewIfNeeded().catch(() => {});
    });

    const regions = [];
    for (const s of spots) {
      if (missing.includes(s.target)) continue;
      const [box] = await this.#boxes([s.target], false);
      if (box) regions.push({ box, note: s.note, tone: s.tone ?? "focus" });
      else missing.push(s.target);
    }
    const redactions = await this.#boxes(spec.redact ?? [], true);
    const context = [new URL(this.#page.url()).host, new Date().toISOString().slice(0, 16).replace("T", " ")];
    const fullPage = Boolean(spec.full_page);

    await this.#cinema("hide");
    let clean;
    try {
      if (spec.keep_clean) {
        await this.#page.evaluate(drawAnnotation, { regions: [], redactions, context: [], notes: [], dim: false });
        clean = await this.#page.screenshot({ type: "png", fullPage });
      }
      const drawn = await this.#page.evaluate(drawAnnotation, {
        regions, redactions, title: spec.title ?? spec.name, context, notes: spec.notes ?? [],
        dim: spec.dim ?? regions.length > 0,
      });
      await this.#capture.fresh();
      const png = await this.#page.screenshot({ type: "png", fullPage });
      await this.#capture.film(index, label, () => this.#hold(TIMING.shotHold));
      const shot = { step: index, name: spec.name, title: spec.title ?? spec.name, png, clean,
        url: this.#page.url(), missing, crowded: Boolean(drawn?.crowded), notes: spec.notes ?? [],
        spots: spots.map((s) => s.note).filter(Boolean) };
      this.shots.push(shot);
      return shot;
    } finally {
      await this.#page.evaluate(removeAnnotation).catch(() => {});
      await this.#cinema("show");
    }
  }

  async #verify(step, index, label) {
    const lastAction = () => this.metrics.at(-1) ?? this.#lastAction();
    const { observed, pass, measured, metric, value } = await this.#capture.idle(() =>
      judge(this.#page, step, { perf: this.#perf, lastAction }), { reason: "check", waited: checkWait });
    const verdict = { step: index, case: step.case, label, named: Boolean(step.label), expected: step.expected,
      observed, pass, measured, detail: step.detail, ...(metric ? { metric, value } : {}) };
    return this.#showVerdict(verdict);
  }

  async #showVerdict(verdict) {
    this.verdicts.push(verdict);
    const { step: index, label, pass } = verdict;
    await this.#film(index, label, async () => {
      await this.#cinema("verdict", {
        pass,
        title: `${verdict.case || label} · ${pass ? t("labels.pass") : t("labels.fail")}`,
        rows: [[t("labels.what"), label], [t("labels.expected"), verdict.expected], [t("labels.observed"), verdict.observed]],
      });
      await this.#hold(TIMING.verdictHold);
      await this.#cinema("unverdict");
    });
    return verdict;
  }

  async #a11y(step, index, label) {
    const { summary } = await this.#capture.idle(() => scanA11y(this.#page, {
      include: step.include, exclude: step.exclude, tags: step.tags, disableRules: step.disable_rules,
      failOn: step.fail_on,
    }));
    return this.#showVerdict({
      step: index, case: step.case ?? "", label, named: Boolean(step.label), expected: a11yExpected(summary.fail_on),
      observed: a11yObserved(summary), pass: summary.failing === 0, measured: true, a11y: summary,
    });
  }
}

