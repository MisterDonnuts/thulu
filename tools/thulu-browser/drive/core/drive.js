
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { t } from "../../i18n.js";
import { sameValue } from "../../lib/same-value.js";
import { asksToType, checkParts, closeSteps, currentAction, currentPart, missingBeforeLast, moveOn, newLedger, openSteps, partsView, pressedPart, reopenLater, waitSeconds } from "./ledger.js";
import { pageAnswer, siteFact } from "./answers.js";
import { goalWords, namedKey, namedTarget, namesIn, words } from "./names.js";
import { pageChange } from "./change.js";
import { describe, fingerprint, keyIn, reads } from "./elements.js";
import { candidateValues, forgetTyped, partValues, pending, pendingOption, prob, standaloneSelects, valueShown, withLabeledValues, withNameParts } from "./values.js";

const PACK = JSON.parse(readFileSync(new URL("./questions.json", import.meta.url), "utf-8"));
export const pack = () => PACK;
const MAX_STEPS = 60;
const DEFAULT_STEPS = 25;

const TOGGLES = new Set(["checkbox", "radio", "switch"]);

export const noul = (instructions, criteria) => ({ type: "noul", instructions, ...(criteria ? { criteria } : {}) });
export const choice = (instructions, criteria) => ({ type: "choice", instructions, criteria });

const LOOKS = /^(?:done|last_ok|final_outcome|part|part:.*|step:.*)$/;
const pick = (questions, look) => Object.fromEntries(Object.entries(questions).filter(([k]) => LOOKS.test(k) === look));

export function ranked(answer) {
  if (!answer?.probabilities) return [];
  return Object.entries(answer.probabilities).sort((a, b) => b[1] - a[1]);
}

export function buildQuestions({ goal, obs, values, typed, lastFill, n, history, ledger = [], notes = [], facts = [], avoid, committed = false, canAsk = false, canGoBack = true, since = 0, P = PACK }) {
  const Q = P.questions;
  const sitesNamed = (host) => {
    const label = host.split(".").slice(-2, -1)[0] ?? "";
    return ` ${String(goal).toLowerCase()} `.includes(label.length >= 4 ? label : host.replace(/^www\./, ""));
  };
  const elsewhere = (e) => e.external && !sitesNamed(e.href.split("/")[0].toLowerCase());
  const opens = (e) => Boolean(currentAction(ledger)?.step) && e.kind === "fill" && e.role === "combobox" && e.tag !== "select";
  const usable = (k) => obs.elements.filter((e) => (e.kind === k || (k === "click" && opens(e))) && !e.states.includes("disabled")
    && !(k === "click" && (avoid?.ids.has(e.id) || elsewhere(e))));
  const said = goalWords(goal);
  const goalNames = (e) => namesIn(said, e);
  const cap = (list, max) => [...list.filter(goalNames), ...list.filter((e) => !goalNames(e) && e.inView),
    ...list.filter((e) => !goalNames(e) && !e.inView)].slice(0, max);
  const clickables = cap(usable("click"), P.max_targets ?? 120);
  const fillables = cap(usable("fill"), 60);
  const selects = cap(usable("select"), 8);
  const crit = (list) => Object.fromEntries(list.map((e) => [e.id, describe(e)]));

  const actionCrit = { ...Q.action.criteria };
  if (!clickables.length) delete actionCrit.click;
  const toType = Object.keys(values).filter((k) => !typed?.[k]?.sent);
  if (!(fillables.length && toType.length) && !selects.length) delete actionCrit.fill;
  if (!lastFill) delete actionCrit.press_enter;
  const now = currentAction(ledger);
  const listed = ledger.some((p) => p.steps);
  const key = namedKey(now?.text ?? (ledger.length ? "" : goal));
  if (!key || key === "Enter") delete actionCrit.press_key;
  else actionCrit.press_key = actionCrit.press_key.replace("{key}", key);
  if (n === 1 || !canGoBack || avoid?.back || committed) delete actionCrit.back;
  if (!obs.canScroll) delete actionCrit.scroll;
  if (!canAsk) delete actionCrit.ask;

  const state = {
    goal,
    provided_values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.secret ? `<secret ${k}>` : v.value])),
    already_filled: Object.fromEntries(Object.entries(typed).filter(([, v]) => !v.sent).map(([k, v]) => [k, v.el])),
    ...(Object.values(typed).some((v) => v.sent)
      ? { already_sent: Object.entries(typed).filter(([, v]) => v.sent).map(([k]) => k) } : {}),
    values_in_place: Object.fromEntries(Object.entries(values).filter(([, v]) => !v.secret)
      .map(([k, v]) => [k, obs.elements.filter((e) => e.kind === "fill" && e.value && sameValue(e.value, v.value))
        .map((e) => `${e.id} ${e.role} "${e.name}" already holds it`)]) // i18n-ignore text the executor reads
      .filter(([, l]) => l.length)),
    ...(notes.length ? { coach_notes: notes } : {}),
    ...(facts.length ? { site_said: facts } : {}),
    ...(ledger.length ? {
      parts: ledger.map((p) => ({ part: p.n, text: p.text.slice(0, 300), ...(p.done || p.unsure ? { status: partStatus(p) } : {}),
        ...(p.doneWhen ? { done_when: p.doneWhen } : {}),
        ...(p.steps ? { actions_made: p.steps.filter((x) => x.done).map((x) => x.text), actions_left: openSteps(p).map((x) => x.text) } : {}),
        ...(p.proof ? { proof: p.proof } : {}), ...(p.before ? { done_in_earlier_browser: p.before } : {}) })),
    } : {}),
    ...(listed && now ? { do_now: now.text, history_of_do_now: since > 0 ? history.slice(-since) : [] } : {}),
    page: { url: obs.url, title: obs.title, headings: obs.headings, text: obs.text },
    interactive_elements: obs.elements.map((e) => `${e.id}: ${describe(e)}`),
    history: history.slice(-(P.history_len ?? 14)),
  };
  const questions = {
    done: noul(Q.done.instructions, Q.done.criteria),
    action: choice(Q.action.instructions, actionCrit),
  };
  if (actionCrit.click) {
    questions.click_target = choice(Q.click_target.instructions, { ...crit(clickables), none: Q.click_target.none });
    questions.commit_target = choice(Q.commit_target.instructions, { ...crit(clickables), none: "no element here makes anything final" }); // i18n-ignore text the executor reads
  }
  if (n > 1) questions.last_ok = noul(Q.last_ok.instructions, Q.last_ok.criteria);
  questions.final_outcome = noul(Q.final_outcome.instructions, Q.final_outcome.criteria);
  if (fillables.length) {
    for (const [k, v] of Object.entries(values)) {
      const what = v.secret ? `the secret value named "${k}"` : `"${v.value}" (named "${k}")`; // i18n-ignore text the executor reads
      questions[`bind:${k}`] = choice(`${Q.bind_value.instructions}\nValue: ${what}`, { ...crit(fillables), none: Q.bind_value.none }); // i18n-ignore text the executor reads
    }
  }
  for (const el of selects) {
    const opts = Object.fromEntries((el.options || []).slice(0, 250).map((o, i) => [`o${i}`, o]));
    questions[`option:${el.id}`] = choice(`${Q.select_option.instructions}\nDropdown: ${describe(el)}`, { ...opts, keep: Q.select_option.keep }); // i18n-ignore text the executor reads
  }
  if (ledger.length >= 2 && Q.part) {
    questions.part = choice(Q.part.instructions, Object.fromEntries(ledger.map((p) => [`part${p.n}`, p.text.slice(0, 200)])));
  }
  for (const p of ledger.filter((x) => !x.done).slice(0, 8)) {
    const when = p.doneWhen ? `\nDone when: ${p.doneWhen.slice(0, 200)}` : ""; // i18n-ignore text the executor reads
    questions[`part:${p.n}`] = noul(`${Q.part_done.instructions}\nPart ${p.n}: ${p.text.slice(0, 300)}${when}`, Q.part_done.criteria); // i18n-ignore text the executor reads
  }
  if (listed && now) {
    questions.action.instructions = `${Q.do_now.action.replace("{action}", now.text)} ${Q.action.instructions}`;
    if (questions.click_target) questions.click_target.instructions = Q.do_now.click_target.replace("{action}", now.text);
    const part = ledger[now.n - 1];
    for (const x of now.step ? openSteps(part).slice(0, P.steps_asked ?? 4) : []) {
      questions[`step:${now.n}.${part.steps.indexOf(x) + 1}`] = noul(`${Q.step_done.instructions}\nAction: ${x.text.slice(0, 300)}`, Q.step_done.criteria); // i18n-ignore text the executor reads
    }
  }
  return { state, questions, actionCrit, clickables, fillables, selects };
}


const partStatus = (p) => (p.done ? "done" : p.unsure ? "unconfirmed" : "pending");

export function decisionView(A, { obs, fills }) {
  const top = (a, n) => ranked(a).slice(0, n).map(([k, p]) => ({ option: k, p: Math.round(p * 100) / 100 }));
  const label = (id) => {
    const el = obs.elements.find((e) => e.id === id);
    return el ? describe(el).slice(0, 120) : id;
  };
  return {
    done: Math.round((A.done?.noul ?? 0) * 100) / 100,
    action: top(A.action, 3),
    click: A.click_target ? top(A.click_target, 3).map((o) => ({ ...o, option: label(o.option) })) : [],
    fills: fills.map((f) => (f.type === "fill"
      ? { value: f.key, secret: f.v.secret, field: describe(f.el).slice(0, 120), p: Math.round(f.p * 100) / 100 }
      : { option: f.opt, field: describe(f.el).slice(0, 120), p: Math.round(f.p * 100) / 100 })),
    part: null,
  };
}

const IMAGES = ["off", "doubt", "always"];
const CHOICES_MAX = 4;

async function choicesOn(surface, obs, A) {
  const ids = ranked(A.click_target).map(([id]) => id).filter((id) => obs.elements.some((e) => e.id === id)).slice(0, CHOICES_MAX);
  if (!ids.length) return [];
  const boxes = await surface.boxes(ids).catch(() => ({}));
  return ids.filter((id) => boxes[id]).map((id) => {
    const el = obs.elements.find((e) => e.id === id);
    return { id, name: (el.name || describe(el)).replace(/\s+/g, " ").trim().slice(0, 80), box: boxes[id] };
  });
}


const notYet = (text, el) => /\bpaus/iu.test(text) && !/\bplay\b|\breproduc(?!tor|ci)/iu.test(text) && /^play\b/i.test(el?.icon ?? ""); // i18n-ignore words of a goal

function withoutNone(answer) {
  if (!answer?.probabilities || !("none" in answer.probabilities)) return { answer, none: answer?.choice === "none" };
  const { none: p, ...rest } = answer.probabilities;
  const total = Object.values(rest).reduce((a, b) => a + b, 0);
  const probabilities = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, total > 0 && answer.choice !== "none" ? v / total : v]));
  const best = Object.entries(rest).sort((a, b) => b[1] - a[1])[0]?.[0];
  return { answer: { ...answer, choice: answer.choice === "none" ? best : answer.choice, probabilities }, none: answer.choice === "none" };
}

export async function drive(o) {
  const P = PACK;
  const goal = String(o.goal || "").trim();
  const maxSteps = Math.min(Math.max(Number(o.maxSteps) || DEFAULT_STEPS, 1), MAX_STEPS);
  const values = candidateValues(goal, o.values, o.secrets);
  const ledger = o.ledger?.length ? o.ledger.map((p) => ({ ...p })) : newLedger(goal);
  const facts = [...(o.facts ?? [])];
  const changed = new Map();
  const changeWarned = new Set();
  let asks = 0;
  const askedOn = new Set();
  const surface = o.surface;
  const settle = () => surface.settle();
  const notes = (o.hints ?? []).map((h) => String(h).trim()).filter(Boolean).slice(-6);
  const earlier = o.earlier ?? [];
  const history = [];
  const typed = {};
  const everTyped = new Set();
  const seen = new Map();
  const repeats = new Map();
  const nudged = new Set();
  const avoidOn = new Map();
  const inertClicks = new Map();
  const avoidHere = (fp, { id, back = false }) => {
    const a = avoidOn.get(fp) ?? { back: false, ids: new Set() };
    if (id) a.ids.add(id);
    if (back) a.back = true;
    avoidOn.set(fp, a);
  };
  const flips = new Map();
  let committed = false;
  const blocks = new Map();
  let pressedFor = null;
  const cleared = new Set();
  const warned = new Set();
  const stuckOn = new Set();
  const lookedFor = new Set();
  let rereads = 0;
  const steps = [];
  const usage = { calls: 0, ms: 0, images: 0 };
  let images = IMAGES.includes(o.images) ? o.images : "off";
  let clicks = "";
  let pendingLine = null;
  let actionFrom = 0;
  let lastFill = null;
  let failures = 0;
  let doneVotes = 0;
  const loopAsked = new Set();
  let picked = null;
  const begun = Date.now();
  let progressAt = 0;
  let stallAsked = false;
  let onPart = null;
  let byStep = [];
  let commitAsks = 0;
  const started = Date.now();

  let at = null;
  const end = (result, reason) => {
    const out = { result, reason, steps, history, at, parts: ledger, facts, calls: usage.calls, images: usage.images, drive_ms: usage.ms, ms: Date.now() - started };
    o.emit({ state: "ended", result, reason, steps: steps.length, calls: usage.calls, ms: out.ms });
    return out;
  };

  if (ledger.length) o.emit({ state: "parts", step: 0, parts: partsView(ledger) });
  const ended = (n, A, obs, fills, policy, result, reason) => {
    o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), policy });
    return end(result, reason);
  };
  const list = (parts) => parts.map((p) => p.n).join(", ");

  try {
    return await loop();
  } catch (err) {
    const message = String(err?.message ?? err).split("\n")[0];
    if (/crash|Target (page, context or browser )?(has been )?closed/i.test(message)) {
      return end("crashed", t("text.drive_reason_crashed", { message }));
    }
    return end("error", t("text.drive_reason_error", { message }));
  }

  async function loop() {
    await settle();
    for (let n = 1; n <= maxSteps; n++) {
      if (o.control.stop) return end("stopped", t("text.drive_reason_stopped"));
      const obs = await surface.observe({ maxText: P.page_text_chars ?? 2500 });
      const fp = fingerprint(obs);
      if (pendingLine) {
        const { at: i, obs: before, moved } = pendingLine;
        history[i] += pageChange(before, obs) || (moved ? " → the page changed only in how it looks" : ""); // i18n-ignore text the executor reads
        pendingLine = null;
      }
      const vals = withNameParts(withLabeledValues(values, obs, goal), obs);
      forgetTyped(typed, obs, vals);
      at = { url: obs.url, title: obs.title };
      if (!(steps.at(-1)?.kind === "scroll" && steps.at(-1)?.moved)) seen.set(fp, (seen.get(fp) || 0) + 1);
      let askWhy = null;
      if (seen.get(fp) > 3) {
        if (nudged.has(`page ${fp}`)) {
          if (!o.pause || loopAsked.has(fp) || asks >= (P.asks_max ?? 3)) return end("stuck", t("text.drive_reason_loop"));
          loopAsked.add(fp);
          askWhy = "loop_ask";
        }
        nudged.add(`page ${fp}`);
        seen.set(fp, 1);
        nudge(n, `this page (${obs.url}) has now come back four times: what was done since it first appeared goes in a circle. Take a path not tried yet from here (sort, search, a filter, another element, the next part of the goal).`); // i18n-ignore text the executor reads
      }
      if (n - progressAt > (P.stall_steps ?? 12)) {
        if (!o.pause || stallAsked || asks >= (P.asks_max ?? 3)) return end("stuck", t("text.drive_reason_stall", { n: n - 1 - progressAt }));
        stallAsked = true;
        progressAt = n;
        askWhy = "stall_ask";
      }

      const tossed = obs.elements.filter((e) => (flips.get(boxKey(obs, e)) ?? 0) >= (P.max_flips ?? 3)).map((e) => e.id);
      const avoiding = () => {
        const wrong = wrongFor(currentAction(ledger)?.step, obs.elements);
        return tossed.length || wrong.length ? { back: false, ...avoidOn.get(fp), ids: new Set([...(avoidOn.get(fp)?.ids ?? []), ...tossed, ...wrong]) } : avoidOn.get(fp);
      };
      const canAsk = Boolean(o.pause) && asks < (P.asks_max ?? 3) && !askedOn.has(fp);
      if (byStep.length && ledger.every((p) => p.done)) {
        o.emit({ state: "parts", step: n, parts: partsView(ledger) });
        o.emit({ state: "decided", step: n, decision: null, chosen: null, policy: "done_proven" });
        return end("done", t("text.drive_reason_done_proven"));
      }
      const build = () => buildQuestions({ goal, obs, values: vals, typed, lastFill, n, history: [...earlier, ...history], ledger, notes,
        facts: facts.slice(-8), avoid: avoiding(), committed, canAsk, canGoBack: steps.some((s) => s.url !== obs.url), since: history.length - actionFrom, P });
      let built = build();
      o.emit({ state: "asking", step: n, url: obs.url, title: obs.title, elements: obs.elements.length });
      let res;
      let looked = false;
      const taken = picked?.fp === fp ? obs.elements.find((e) => e.id === picked.id) : null;
      picked = null;
      const option = taken ?? pendingOption(obs, lastFill);
      if (option) {
        res = { answers: { done: { noul: 0 }, action: { choice: "click", probabilities: { click: 1 } },
          click_target: { choice: option.id, probabilities: { [option.id]: 1 } } } };
      } else {
        try {
          if (ledger.some((p) => p.steps)) {
            res = await consult(built.state, pick(built.questions, true), unsureWhere);
            if (!res?.answers?.done) return end("error", t("text.drive_reason_bad_answer"));
            const on = await updateLedger(n, obs, vals, res.answers);
            if (on.ended) return on.ended;
            if (on.again) continue;
            if (await waited(n, obs)) continue;
            looked = true;
            built = build();
          }
          const over = looked && !currentPart(ledger);
          if (!over) {
            const act = await consult(built.state, looked ? pick(built.questions, false) : built.questions, (A) => unsureWhat(A) || lookAlikes(A, built.clickables) || steps.at(-1)?.inert || steps.at(-1)?.ok === false);
            res = looked ? { answers: { ...res.answers, ...act?.answers }, pictured: act?.pictured } : act;
          } else res.answers.action = { choice: "done", probabilities: { done: 1 } };
        } catch (err) {
          return end("error", t("text.drive_reason_error", { message: String(err?.message ?? err).split("\n")[0] }));
        }
      }
      const A = res?.answers ?? {};
      if (!A.done || !A.action) return end("error", t("text.drive_reason_bad_answer"));
      const doing = currentAction(ledger);
      const asked = (doing?.step ? doing.text : (ledger[(onPart ?? 0) - 1] ?? currentPart(ledger))?.text) ?? goal;
      const target = withoutNone(A.click_target);
      if (target.answer) A.click_target = target.answer;
      const byName = option ? null : namedTarget(A.click_target, built.clickables, asked, P.name_match_below ?? 0.5);
      if (byName) A.click_target = { ...A.click_target, choice: byName.id };

      const ctx = { obs, values: vals, typed, selects: built.selects };
      let fills = pending(A, ctx, P.bind_threshold ?? 0.6);
      let action = ranked(A.action)[0]?.[0];
      let policy = taken ? "person_pick" : option ? "choose_option" : byName ? "name_match" : "";

      if (!looked) {
        const on = await updateLedger(n, obs, vals, A);
        if (on.ended) return on.ended;
        if (on.again) continue;
      }

      if (looked && ledger.every((p) => p.done || p.unsure)) {
        const never = ledger.filter((p) => p.steps?.some((s) => s.unsure && !s.done));
        if (never.length) {
          const reason = t("text.drive_reason_steps_unproven", { parts: list(never) });
          if (surface.wrote(0)) return ended(n, A, obs, fills, "incomplete", "incomplete", reason);
          for (const p of never) {
            p.unsure = false;
            for (const s of p.steps) s.unsure = false;
          }
          return ended(n, A, obs, fills, "stuck", "stuck", reason);
        }
        return ended(n, A, obs, fills, "steps_made", "done", ledger.some((p) => p.unsure) ? t("text.drive_reason_steps_made") : t("text.drive_reason_done_proven"));
      }
      if (A.done.noul >= P.done_threshold) {
        const lastPart = ledger.at(-1);
        if (lastPart && !lastPart.done && !missingBeforeLast(ledger).length) Object.assign(lastPart, { done: true, proof: `seen on ${obs.title || obs.url}` }); // i18n-ignore text the executor reads
        const missing = ledger.filter((p) => !p.done && !p.unsure);
        const left = missing.find((p) => openSteps(p).length && !warned.has(`steps ${p.n}`));
        if (left && !committed) {
          warned.add(`steps ${left.n}`);
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), chosen: null, policy: "steps_left" });
          nudge(n, `the page looks finished, but part ${left.n} still needs: ${openSteps(left).map((x) => x.text).join("; ")}.`, "part"); // i18n-ignore text the executor reads
          continue;
        }
        if (missing.length) return ended(n, A, obs, fills, "incomplete", "incomplete", t("text.drive_reason_incomplete", { parts: list(missing) }));
        return ended(n, A, obs, fills, "done", "done", t("text.drive_reason_done", { p: A.done.noul.toFixed(2) }));
      }
      if ((A.final_outcome?.noul ?? 0) >= (P.final_threshold ?? 0.7)) {
        const missing = missingBeforeLast(ledger);
        if (missing.length) return ended(n, A, obs, fills, "incomplete", "incomplete", t("text.drive_reason_incomplete", { parts: list(missing) }));
        committed = true;
      }
      if (askWhy) {
        o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), chosen: null, policy: askWhy });
        const ans = await askTester(n, obs, A, fp);
        if (!ans) return o.control.stop ? end("stopped", t("text.drive_reason_stopped")) : end("needs_help", t("text.drive_reason_no_answer"));
        continue;
      }
      const nextChoice = (skip) => {
        const list = ranked(A.action).filter(([k]) => !skip.includes(k) && built.actionCrit[k]);
        if (list[0]?.[0] === "back" && list[0][1] < (P.back_fallback_min ?? 0.4) && list[1]) return list[1];
        return list[0] ?? [];
      };
      const nextAction = (skip) => nextChoice(skip)[0];
      if (action === "done" && ledger.length && ledger.every((p) => p.done)) {
        return ended(n, A, obs, fills, "done_proven", "done", t("text.drive_reason_done_proven"));
      }
      if (action === "done" && A.done.noul < (P.done_vote_min ?? 0.5)) {
        policy = "done_contradicted";
        action = nextAction(["done", "stuck"]);
      } else if (action === "done") {
        doneVotes++;
        if (doneVotes >= 2) {
          const missing = missingBeforeLast(ledger);
          if (missing.length) return end("incomplete", t("text.drive_reason_incomplete", { parts: list(missing) }));
          return end("done", t("text.drive_reason_done_twice"));
        }
        const [next, p] = nextChoice(["done"]);
        const leaves = next === "back" || (next === "click" && obs.elements.find((e) => e.id === A.click_target?.choice)?.role === "link");
        if (!next || leaves || p < (P.done_runner_up_min ?? 0.4)) {
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), chosen: null, policy: "done_recheck" });
          await settle();
          continue;
        }
        action = next;
      } else doneVotes = 0;
      if (action === "stuck" && (A.action.probabilities?.stuck ?? 0) >= P.stuck_threshold) {
        if (!stuckOn.has(fp)) {
          stuckOn.add(fp);
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), chosen: null, policy: "stuck_recheck" });
          await settle();
          continue;
        }
        o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), policy: "stuck" });
        return end("stuck", t("text.drive_reason_stuck"));
      }
      if (action === "stuck") action = nextAction(["stuck", "done"]);
      if (action === "ask") {
        const ans = await askTester(n, obs, A, fp);
        if (!ans) return o.control.stop ? end("stopped", t("text.drive_reason_stopped")) : end("needs_help", t("text.drive_reason_no_answer"));
        continue;
      }
      if (action === "back" && committed) action = ranked(A.action).find(([k]) => !["back", "stuck", "done"].includes(k) && built.actionCrit[k])?.[0];
      if (action === "click" && target.none && !byName && !option) {
        const why = { decision: decisionView(A, { obs, fills }), chosen: null, policy: "no_target" };
        if (!lookedFor.has(fp)) {
          lookedFor.add(fp);
          o.emit({ state: "decided", step: n, ...why });
          await settle();
          continue;
        }
        if (built.actionCrit.scroll) {
          policy = "no_target";
          action = "scroll";
        } else if (canAsk) {
          o.emit({ state: "decided", step: n, ...why });
          const ans = await askTester(n, obs, A, fp);
          if (!ans) return o.control.stop ? end("stopped", t("text.drive_reason_stopped")) : end("needs_help", t("text.drive_reason_no_answer"));
          continue;
        }
      }
      let toFill = fills;
      if (action === "click" && fills.length && P.fill_before_click !== false) {
        const target = obs.elements.find((e) => e.id === A.click_target?.choice);
        const sends = target && (target.role === "button" || target.type === "submit");
        const scoped = sends && target.form >= 0 ? fills.filter((f) => f.el.form === target.form) : [];
        if (scoped.length) {
          policy = "fill_before_click";
          action = "fill";
          toFill = scoped;
        }
      }
      if (action === "click") {
        const target = obs.elements.find((e) => e.id === A.click_target?.choice);
        const first = standaloneSelects(fills, obs, target);
        if (first.length) {
          policy = "select_first";
          action = "fill";
          toFill = first;
        }
      }
      if (action === "fill" && !fills.length) {
        fills = pending(A, ctx, P.bind_fallback ?? 0.5).filter((f) => !f.v?.secret);
        toFill = fills;
        if (fills.length) policy = "fill_below_threshold";
      }
      if (action === "fill" && !fills.length) {
        const target = obs.elements.find((e) => e.id === A.click_target?.choice);
        const sure = built.actionCrit.click && prob(A.click_target) >= (P.fill_click_min ?? 0.5) && target && target.role !== "link";
        if (sure) {
          policy = "fill_as_click";
          action = "click";
        } else if (canAsk) {
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills }), policy: "fill_without_value" });
          const ans = await askTester(n, obs, A, fp, built.fillables);
          if (!ans) return o.control.stop ? end("stopped", t("text.drive_reason_stopped")) : end("needs_help", t("text.drive_reason_no_answer"));
          continue;
        } else {
          policy = "fill_without_binding";
          action = nextAction(["fill", "done", "stuck"]);
        }
      }
      let commit = false;
      if (action === "click") {
        const target = A.click_target?.choice;
        commit = Boolean(target) && A.commit_target?.choice === target && prob(A.commit_target) >= (P.commit_threshold ?? 0.5);
        const suspect = Boolean(target) && (A.commit_target?.probabilities?.[target] ?? 0) >= (P.commit_suspect ?? 0.3);
        const named = (obs.elements.find((e) => e.id === target)?.name ?? "").replace(/\s+/g, " ").trim().toLowerCase();
        const ownStep = Boolean(onPart) && onPart === currentPart(ledger)?.n && named.length >= 3
          && words(ledger[onPart - 1].text).includes(words(named));
        const due = doing?.step && !cleared.has(`${fp} ${target}`) && (openSteps(ledger[doing.n - 1]).length === 1 || prob(A.click_target) >= 0.8) ? doing.n : null;
        const missing = cleared.has(`${fp} ${target}`) ? [] : commit || suspect ? missingBeforeLast(ledger).filter((p) => !(ownStep && p.n === onPart) && !(due && p.n >= due)) : [];
        if (missing.length) {
          const key = `${fp} ${target}`;
          blocks.set(key, (blocks.get(key) || 0) + 1);
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills: toFill }), chosen: action, policy: "commit_blocked" });
          if (blocks.get(key) >= (P.commit_blocks_max ?? 2)) {
            const ok = o.pause && commitAsks < (P.commit_asks_max ?? 2) ? await askCommit(n, obs, missing, target) : undefined;
            if (ok === null) return o.control.stop ? end("stopped", t("text.drive_reason_stopped")) : end("needs_help", t("text.drive_reason_no_answer"));
            if (ok === undefined) return end("stuck", t("text.drive_reason_commit_blocked", { parts: list(missing) }));
            blocks.delete(key);
            if (ok.partOk === true) cleared.add(key);
            continue;
          }
          nudge(n, `clicking ${target} would make the flow final, but part ${list(missing)} has no proof yet. Do it first; if it is already done, open the page that shows it (the cart, the summary).`, "commit"); // i18n-ignore text the executor reads
          continue;
        }
        const el = obs.elements.find((e) => e.id === target);
        const key = el ? changeKey(obs, el) : "";
        if (key && changed.has(key) && !changeWarned.has(key)) {
          changeWarned.add(key);
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills: toFill }), chosen: action, policy: "repeat_change" });
          nudge(n, `${describe(el)} on this page already changed data at step ${changed.get(key)}; clicking it again repeats that change (another item, another order). Do it only if the goal asks for it again; otherwise go on with what is left.`, "repeat_change"); // i18n-ignore text the executor reads
          continue;
        }
      }
      if (action === "click" && doing?.step && (doing.step.held ?? 0) < 3 && notYet(doing.text, obs.elements.find((e) => e.id === A.click_target?.choice))) {
        doing.step.held = (doing.step.held ?? 0) + 1;
        seen.set(fp, (seen.get(fp) ?? 1) - 1);
        o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills: toFill }), chosen: null, policy: "not_yet" });
        await surface.wait(1500);
        continue;
      }
      let fresh = null;
      if (action === "click") {
        fresh = await surface.readAgain(obs, A.click_target?.choice);
        if (!fresh && rereads < (P.rereads_max ?? 3)) {
          rereads++;
          seen.set(fp, (seen.get(fp) ?? 1) - 1);
          o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills: toFill }), chosen: null, policy: "changed" });
          continue;
        }
        rereads = 0;
      }
      o.emit({ state: "decided", step: n, decision: decisionView(A, { obs, fills: toFill }), chosen: action ?? null, policy, pictured: Boolean(res.pictured) });
      if (!action) return end("stuck", t("text.drive_reason_no_action"));
      if (o.control.stop) return end("stopped", t("text.drive_reason_stopped"));

      const urlBefore = surface.where();
      const watching = await surface.watch();
      let act;
      try {
        act = await surface.act(action, { A, obs, fresh, first: Boolean(doing?.step) && !doing.step.tries, toFill, lastFill, steps, goal, part: doing?.step ? ledger[doing.n - 1].text : asked, action_text: asked });
      } catch (err) {
        act = { kind: action, ok: false, error: String(err?.message ?? err).split("\n")[0] };
        if (action === "click") avoidHere(fp, { id: A.click_target?.choice });
      }
      await settle();
      const heard = await watching.end(act);
      const toggled = act.kind === "click" && obs.elements.some((e) => e.id === act.el && TOGGLES.has(e.role));
      const stirred = heard.moved;
      const inert = act.ok && ["click", "press_enter", "press_key"].includes(act.kind) && !toggled && heard.where === urlBefore
        && !heard.requested && stirred === false;
      const { said, refused, dialogs } = heard;
      const kept = act.ok && act.kind === "fill" ? await surface.notKept(act.fills) : [];
      const step = { n, url: obs.url, kind: act.kind, ok: act.ok, summary: act.summary ?? "", error: act.error ?? "", said, refused, kept, inert: inert && !dialogs.length, moved: act.moved };
      steps.push(step);
      o.emit({ state: "acted", step: n, ok: act.ok, kind: act.kind, summary: act.summary ?? "", error: act.error ?? "",
        said, refused: refused.map((r) => `${r.method} ${r.path} ${r.status}`), kept });
      const answer = pageAnswer({ said, refused, kept, inert: step.inert, dialogs });
      step.answer = answer;
      if (refused.length) remember(siteFact(step, answer));
      if (act.ok && act.kind === "click" && !refused.length && heard.wrote) {
        const el = obs.elements.find((e) => e.id === act.el);
        if (el) changed.set(changeKey(obs, el), n);
      }

      if (act.ok) {
        failures = 0;
        if (doing?.step && act.kind !== "scroll") doing.step.tries++;
        pressedFor = doing?.step && act.kind === "click" ? { step: doing.step, key: keyIn(obs.elements, act.el) } : null;
        if (commit) committed = true;
        if (inert && act.kind === "click") {
          const key = `${fp} ${act.el}`;
          inertClicks.set(key, (inertClicks.get(key) ?? 0) + 1);
          if (inertClicks.get(key) >= 2) avoidHere(fp, { id: act.el });
        }
        if (act.kind === "click" && !refused.length && !said.length) {
          const pressed = pressedPart(ledger, obs.elements.find((e) => e.id === act.el), `step ${n} ${act.summary}`.slice(0, 220)); // i18n-ignore text the executor reads
          if (pressed) byStep.push(pressed.n);
        }
        const box = act.kind === "click" && obs.elements.find((e) => e.id === act.el && TOGGLES.has(e.role));
        if (box) flips.set(boxKey(obs, box), (flips.get(boxKey(obs, box)) ?? 0) + 1);
        const sig = `${fp} ${JSON.stringify(act.sig ?? act.kind)}`;
        repeats.set(sig, (repeats.get(sig) || 0) + 1);
        if (repeats.get(sig) >= (P.max_repeats ?? 3) && act.kind !== "scroll") {
          if (nudged.has(sig)) return end("stuck", t("text.drive_reason_repeat", { what: act.summary }));
          nudged.add(sig);
          repeats.set(sig, 0);
          avoidHere(fp, { id: act.kind === "click" ? act.el : undefined, back: act.kind === "back" });
          nudge(n, `"${act.summary}" was done three times from the same page and did not move the goal forward, so it is not offered on that page any more. Read what the page answered each time and try something else.`); // i18n-ignore text the executor reads
        }
        if (act.kind === "fill") {
          for (const f of act.fills) {
            if (!f.key) continue;
            typed[f.key] = { el: f.el, url: obs.url };
            const whole = vals[f.key.replace(/\.(?:first|last)$/, "")];
            if (whole?.value && !whole.secret) everTyped.add(whole.value);
          }
          lastFill = act.fills.at(-1);
        } else {
          const el = act.kind === "click" ? obs.elements.find((e) => e.id === act.el) : null;
          const sends = act.kind === "press_enter" || el?.role === "button" || el?.type === "submit";
          if (lastFill?.key && typed[lastFill.key] && sends && !refused.length) {
            typed[lastFill.key].submitted = true;
          }
          lastFill = null;
        }
        const now = heard.where;
        const el = act.kind === "click" && obs.elements.find((e) => e.id === act.el);
        const sighted = el && res.pictured && doing?.step && !el.name && prob(A.click_target) >= 0.6
          ? ` (in the picture of the page, the element for: ${doing.text.slice(0, 120)})` : ""; // i18n-ignore text the executor reads
        const moved = now !== urlBefore ? ` → now at ${now}` : ""; // i18n-ignore text the executor reads
        const on = onPart ?? currentPart(ledger)?.n;
        const part = on ? ` [part ${on}]` : ""; // i18n-ignore text the executor reads
        history.push(`step ${n}${part}: ${act.summary}${sighted}${moved}${answer}`); // i18n-ignore text the executor reads
        if (["click", "press_enter", "press_key"].includes(act.kind) && !moved && !step.inert) pendingLine = { at: history.length - 1, obs, moved: stirred };
      } else {
        failures++;
        history.push(`step ${n}: FAILED ${act.kind}: ${act.error}${answer}`); // i18n-ignore history the executor reads, in its language
        if (failures >= 3) return end("stuck", t("text.drive_reason_failures"));
      }
    }
    return end("step_limit", t("text.drive_reason_step_limit", { max: maxSteps }));
  }

  async function updateLedger(n, obs, vals, A) {
    const last = steps.at(-1);
    const due = currentAction(ledger);
    const score = due?.step?.tries ? A[`step:${due.n}.${ledger[due.n - 1].steps.indexOf(due.step) + 1}`]?.noul ?? 0 : 0;
    const against = last?.refused?.length || last?.kept?.length || last?.inert || last?.said?.length;
    const proven = score >= (P.step_tried_min ?? 0.5) && !against;
    const lastFailed = !proven && n > 1 && last?.ok && last.kind !== "scroll" && (A.last_ok?.noul ?? 1) < (P.last_ok_min ?? 0.3);
    if (lastFailed && pressedFor?.key && pressedFor.step === due?.step && score < (P.step_unsure_min ?? 0.25)) {
      const wrong = (due.step.wrong ??= {});
      wrong[pressedFor.key] = (wrong[pressedFor.key] ?? 0) + 1;
    }
    pressedFor = null;
    if (lastFailed) {
      nudge(n, `the last step (${last.summary}) did not do what it was meant to, judging by what the page answered: fix that before going on.`, "last_step"); // i18n-ignore text the executor reads
      if (last.answer) remember(siteFact(last, last.answer));
    }
    if (ledger.length && !lastFailed) {
      const line = history.filter((h) => h.startsWith("step ")).at(-1) ?? "";
      const proof = `${line ? `${line.slice(0, 160)}; ` : ""}seen on ${obs.title || obs.url}`.slice(0, 220); // i18n-ignore text the executor reads
      const ofNow = currentPart(ledger);
      const held = (v) => everTyped.has(v) || obs.elements.some((e) => e.kind === "fill" && String(e.value ?? "").toLowerCase().includes(v.toLowerCase()));
      for (const [i, x] of (ofNow?.steps ?? []).entries()) {
        if (A[`step:${ofNow.n}.${i + 1}`] && asksToType(x.text) && partValues(x.text).some((v) => !held(v))) A[`step:${ofNow.n}.${i + 1}`] = { noul: 0 };
      }
      const made = closeSteps(ledger, A, { min: P.part_done_threshold ?? 0.7, tried: P.step_tried_min ?? 0.5, clicked: last?.kind === "click" });
      if (made.length) {
        actionFrom = history.length;
        progressAt = n;
        if (onPart !== ofNow.n) onPart = null;
        seen.clear();
      }
      const checked0 = checkParts(ledger, A, P.part_done_threshold ?? 0.7, proof);
      reopenLater(ledger, checked0.closed, surface.wrote(begun));
      const said = Number(String(A.part?.choice ?? "").replace(/^part/, ""));
      if (said && prob(A.part) >= (P.part_said_min ?? 0.5)) onPart = said;
      if (onPart && ledger[onPart - 1]?.done) onPart = null;
      const claimed = [...new Set([...checked0.closed, ...moveOn(ledger, A.part, P.part_move_min ?? 0.6, proof, { typed: steps.some((s) => s.kind === "fill" || s.kind === "select") }), ...byStep])].sort((a, b) => a - b);
      const closed = claimed.filter((k) => {
        if (ledger[k - 1].steps) return true;
        const typing = asksToType(ledger[k - 1].text);
        const missing = partValues(ledger[k - 1].text).filter((v) => (typing ? !everTyped.has(v) : !valueShown(v, { typed: everTyped, obs })));
        if (!missing.length) return true;
        Object.assign(ledger[k - 1], { done: false, proof: "" });
        if (!warned.has(`value ${k}`)) {
          warned.add(`value ${k}`);
          nudge(n, `part ${k} names ${missing.map((v) => `"${v}"`).join(", ")}, which is neither typed nor on the page yet: the part is not done.`, "part"); // i18n-ignore text the executor reads
        }
        return false;
      });
      byStep = [];
      const skipped = closed.includes(checked0.skipped?.n) ? null : checked0.skipped;
      if (closed.length) actionFrom = history.length;
      if (closed.length || made.length) {
        progressAt = n;
        o.emit({ state: "parts", step: n, parts: partsView(ledger) });
      }
      const checked = await checkpoints(n, obs, closed);
      if (checked === null) return { ended: o.control.stop ? end("stopped", t("text.drive_reason_stopped")) : end("needs_help", t("text.drive_reason_no_answer")) };
      if (checked) return { again: true };
      if (skipped && !warned.has(skipped.n)) {
        warned.add(skipped.n);
        nudge(n, `part ${skipped.n} (${skipped.text.slice(0, 120)}) has no proof in the history or on the page, but the run is past it. Do part ${skipped.n} now before going on.`, "part"); // i18n-ignore text the executor reads
      }
    }
    return {};
  }

  async function waited(n, obs) {
    const due = currentAction(ledger);
    const s = waitSeconds(due?.step?.text);
    if (!s) return false;
    for (let left = s; left > 0 && !o.control.stop; left -= 10) await surface.wait(Math.min(left, 10) * 1000, due.step.text.slice(0, 160));
    due.step.done = true;
    steps.push({ n, url: obs.url, kind: "wait", ok: true, summary: `waited ${s} s`, error: "" }); // i18n-ignore text the executor reads
    history.push(`step ${n} [part ${due.n}]: waited ${s} s`); // i18n-ignore text the executor reads
    actionFrom = history.length;
    progressAt = n;
    o.emit({ state: "acted", step: n, ok: true, kind: "wait", summary: `waited ${s} s`, error: "", said: [], refused: [], kept: [] }); // i18n-ignore text the executor reads
    o.emit({ state: "parts", step: n, parts: partsView(ledger) });
    return true;
  }

  function answeredBy(res) {
    if (!res?.clicks || res.clicks === clicks) return;
    if (clicks && IMAGES.includes(res.images)) images = res.images;
    clicks = res.clicks;
  }

  async function consult(state, questions, unsure) {
    const ask = async (q, image) => {
      const body = { state, questions: q };
      if (image) {
        const ref = `screenshot-${image.ref}`;
        body.state = { ...state, page: { ...state.page, screenshot: ref } };
        body.assets = { [ref]: { type: "image", format: image.format, data_base64: image.data_base64 } };
        body.questions = { ...q };
        for (const k of ["click_target", "action"]) if (q[k]) body.questions[k] = { ...q[k], instructions: `${q[k].instructions} ${P.questions.screenshot.instructions}` };
        usage.images++;
      }
      const t0 = Date.now();
      usage.calls++;
      try {
        const res = await o.ask(body);
        answeredBy(res);
        return res;
      } finally {
        usage.ms += Date.now() - t0;
      }
    };
    const picture = async () => {
      const shot = await surface.shot().catch(() => null);
      return shot ? { ...shot, ref: randomUUID() } : null;
    };
    const withPicture = async (q) => {
      const image = await picture();
      if (!image) return null;
      try {
        return await ask(q, image);
      } catch (err) {
        images = "off";
        o.emit({ state: "no_images", reason: String(err?.message ?? err).split("\n")[0] });
        return null;
      }
    };
    if (images === "always") {
      const seen = await withPicture(questions);
      return seen ? { ...seen, pictured: true } : ask(questions);
    }
    const res = await ask(questions);
    if (images !== "doubt" || !res?.answers || !unsure(res.answers)) return res;
    const look = Object.keys(questions).some((k) => k === "action") ? pick(questions, false) : questions;
    const again = await withPicture(look);
    return again?.answers ? { ...res, answers: { ...res.answers, ...again.answers }, pictured: true } : res;
  }

  function unsureWhat(A) {
    if (!A.action) return false;
    if (A.action.choice === "click" && A.click_target?.choice === "none") return true;
    if (prob(A.action) < (P.doubt_action ?? 0.5)) return true;
    return A.action.choice === "click" && prob(A.click_target) < (P.doubt_target ?? 0.6);
  }

  function wrongFor(step, elements) {
    const out = Object.keys(step?.wrong ?? {}).filter((k) => step.wrong[k] >= 2);
    return out.length ? elements.filter((e) => out.includes(keyIn(elements, e.id))).map((e) => e.id) : [];
  }

  function lookAlikes(A, clickables) {
    if (A.action?.choice !== "click") return false;
    const el = clickables.find((e) => e.id === A.click_target?.choice);
    return Boolean(el) && clickables.some((e) => e !== el && reads(e) === reads(el));
  }

  function unsureWhere(A) {
    const now = currentAction(ledger);
    if (!now?.step?.tries) return false;
    const part = ledger[now.n - 1];
    const p = A[`step:${now.n}.${part.steps.indexOf(now.step) + 1}`]?.noul ?? 0;
    return (p >= 0.25 && p < 0.75) || (p >= 0.75 && openSteps(part).length === 1 && (A[`part:${now.n}`]?.noul ?? 0) < 0.5);
  }

  async function askTester(n, obs, A, fp, fields) {
    asks++;
    askedOn.add(fp);
    const cur = currentPart(ledger);
    const view = decisionView(A, { obs, fills: [] });
    const req = { kind: "help", step: n, url: obs.url, title: obs.title, part: cur ? { n: cur.n, text: cur.text } : null,
      options: [...view.click, ...view.action.filter((x) => !["ask", "click"].includes(x.option))].slice(0, 4),
      ...(fields ? { need: "value", fields: fields.slice(0, 6).map((e) => describe(e).slice(0, 80)) } : {}) };
    const choices = fields ? [] : await choicesOn(surface, obs, A);
    o.emit({ state: "paused", ...req, ...(choices.length ? { choices } : {}) });
    const ans = await o.pause(req);
    const el = choices.some((c) => c.id === ans?.pick) ? obs.elements.find((e) => e.id === ans.pick) : null;
    if (el) {
      picked = { fp, id: el.id };
      ans.hint = `click ${describe(el).slice(0, 120)}`; // i18n-ignore text the executor reads
    }
    return resumed(n, "help", ans);
  }

  async function askCommit(n, obs, missing, target) {
    commitAsks++;
    const el = obs.elements.find((e) => e.id === target);
    const parts = missing;
    const req = { kind: "commit", step: n, url: obs.url, title: obs.title, target: el ? describe(el).slice(0, 100) : target,
      parts: parts.map((p) => ({ n: p.n, text: p.text, done_when: p.doneWhen ?? "" })) };
    o.emit({ state: "paused", ...req });
    const ans = resumed(n, "commit", await o.pause(req));
    if (!ans) return null;
    if (ans.partOk === true) {
      for (const p of parts.filter((x) => !openSteps(x).length)) Object.assign(p, { done: true, unsure: false, confirmed: true, proof: `the tester confirmed it before the final click at step ${n}` }); // i18n-ignore text the executor reads
      o.emit({ state: "parts", step: n, parts: partsView(ledger) });
    }
    return ans;
  }

  async function checkpoints(n, obs, closed) {
    let paused = false;
    for (const k of closed) {
      const part = ledger.find((p) => p.n === k);
      if (!part?.check || !part.done || !o.pause) continue;
      paused = true;
      const req = { kind: "checkpoint", step: n, url: obs.url, title: obs.title,
        part: { n: part.n, text: part.text, done_when: part.doneWhen ?? "", proof: part.proof }, next: currentPart(ledger)?.n ?? null };
      o.emit({ state: "paused", ...req });
      const ans = resumed(n, "checkpoint", await o.pause(req));
      if (!ans) return null;
      if (ans.partOk === false) {
        Object.assign(part, { done: false, unsure: false, proof: "", best: 0 });
        for (const x of part.steps ?? []) Object.assign(x, { done: false, unsure: false, tries: 0 });
        actionFrom = history.length;
        o.emit({ state: "parts", step: n, parts: partsView(ledger) });
      }
    }
    return paused;
  }

  function resumed(n, kind, ans) {
    if (!ans) return null;
    const hint = String(ans.hint ?? "").trim();
    if (hint) {
      notes.push(hint);
      if (notes.length > 6) notes.shift();
    }
    const given = Object.entries(ans.values ?? {}).filter(([k, v]) => k && v !== "" && v !== null && v !== undefined);
    for (const [k, v] of given) values[k] = { value: String(v), secret: false };
    o.emit({ state: "resumed", step: n, kind, hint, part_ok: ans.partOk ?? null, by: ans.by === "person" ? "person" : "tester" });
    const verdict = ans.partOk === false ? " (that part is not done yet)" : ans.partOk === true ? " (that part is confirmed)" : ""; // i18n-ignore text the executor reads
    const named = given.length ? ` (values to type: ${given.map(([k]) => k).join(", ")})` : ""; // i18n-ignore text the executor reads
    history.push(`NOTICE after step ${n}: the ${ans.by === "person" ? "person" : "tester"} answered${verdict}${named}${hint ? `: ${hint}` : ""}`); // i18n-ignore text the executor reads
    return ans;
  }

  function remember(fact) {
    if (facts.includes(fact)) return;
    facts.push(fact);
    if (facts.length > 12) facts.shift();
  }

  function nudge(n, note, why = "loop") {
    history.push(`NOTICE after step ${n}: ${note}`); // i18n-ignore text the executor reads
    o.emit({ state: "nudged", step: n, note, why });
  }
}

function boxKey(obs, el) {
  return `${changeKey(obs, el)} ${el.near ?? ""}`;
}

function changeKey(obs, el) {
  return `${obs.url} ${obs.headings.slice(0, 3).join("|")} ${el.role} "${el.name}" ${el.href ?? ""}`;
}
