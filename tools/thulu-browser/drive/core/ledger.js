export function goalParts(goal) {
  const parts = String(goal).split(/\s(?=\d+\)\s)/).map((s) => s.trim()).filter((s) => /^\d+\)\s/.test(s));
  return parts.length >= 2 ? parts : [];
}

function stepsOf(g) {
  const list = (Array.isArray(g.steps) ? g.steps : []).map((s) => String(s ?? "").trim()).filter(Boolean).slice(0, 12);
  return list.length ? list.map((text) => ({ text, done: false, unsure: false, tries: 0, since: 0 })) : null;
}

export function newLedger(goal, goals) {
  if (goals?.length) {
    const listed = goals.some((g) => stepsOf(g));
    const steps = (g) => stepsOf(g) ?? (listed ? stepsOf({ steps: [g.do] }) : null);
    return goals.map((g, i) => ({ n: i + 1, text: `${i + 1}) ${String(g.do).trim()}`, doneWhen: String(g.done_when ?? "").trim(),
      check: g.check === true, done: false, proof: "", ...(steps(g) ? { steps: steps(g) } : {}) }));
  }
  return goalParts(goal).map((text, i) => ({ n: i + 1, text, done: false, proof: "" }));
}

export function goalOf(goals) {
  return goals.map((g, i) => `${i + 1}) ${String(g.do).trim()}`).join(" ");
}

export function carryLedger(goal, earlier, sameBrowser, goals) {
  const key = (s) => String(s).toLowerCase().replace(/\s+/g, " ").trim();
  const prev = new Map((earlier ?? []).map((p) => [key(p.text), p]));
  return newLedger(goal, goals).map((p) => {
    const old = prev.get(key(p.text));
    if (!old) return p;
    if (sameBrowser) return { ...p, ...(p.steps && old.steps ? { steps: old.steps.map((s) => ({ ...s, tries: 0, since: 0 })) } : {}), done: old.done, unsure: old.unsure ?? false, proof: old.proof, best: old.best ?? 0, ...(old.done ? { kept: true } : {}) };
    const before = old.done || old.unsure ? old.proof : old.before;
    return before ? { ...p, before } : p;
  });
}

const WAIT = /^(?:wait|esper\p{L}*|let it (?:play|run)|dej\p{L}* (?:sonar|correr))\b[^\d]{0,40}(\d{1,3})\s*(?:s|sec|secs|seconds?|seg|segundos?)\b/iu; // i18n-ignore words of a goal

export const waitSeconds = (text) => Math.min(Number(WAIT.exec(String(text ?? "").trim())?.[1] ?? 0), 60);

export function currentPart(ledger) {
  return ledger.find((p) => !p.done && !p.unsure) ?? null;
}

const MADE = 0.25;

export const openSteps = (p) => (p?.steps ?? []).filter((s) => !s.done && !s.unsure);

export function currentAction(ledger) {
  const p = currentPart(ledger);
  if (!p) return null;
  const [step] = openSteps(p);
  if (step) return { n: p.n, step, text: step.text };
  return { n: p.n, step: null, text: p.text.replace(/^\s*\d+\)\s*/, "") };
}

export function closeSteps(ledger, A, { min = 0.7, tried = 0.5, giveUp = 2, clicked = false } = {}) {
  const p = currentPart(ledger);
  const closed = [];
  if (!p?.steps) return closed;
  for (const s of openSteps(p)) {
    const score = A[`step:${p.n}.${p.steps.indexOf(s) + 1}`]?.noul;
    if (score === undefined) break;
    const twin = clicked && closed.some((c) => sameText(c.text, s.text));
    if (!twin && score >= (s.tries ? tried : min)) Object.assign(s, { done: true });
    else if (s.tries >= giveUp * 2 || (s.tries >= giveUp && score >= 0.25)) Object.assign(s, { unsure: true });
    else break;
    closed.push(s);
  }
  return closed;
}

const sameText = (a, b) => a.toLowerCase().replace(/\W+/g, " ").trim() === b.toLowerCase().replace(/\W+/g, " ").trim();

export function checkParts(ledger, A, min, proof, half = 0.5) {
  const closed = [];
  for (const p of ledger) {
    const s = A[`part:${p.n}`]?.noul ?? 0;
    p.best = Math.max(p.best ?? 0, s);
    const listed = Boolean(p.steps) && !openSteps(p).length;
    if (p.done || openSteps(p).length) continue;
    if (listed && !p.unsure && s < MADE) {
      Object.assign(p, { unsure: true, proof: `every action was made; the page does not clearly show the outcome (${s.toFixed(2)})` }); // i18n-ignore text the executor reads
      closed.push(p.n);
      continue;
    }
    if (s < (listed ? MADE : min)) continue;
    Object.assign(p, { done: true, unsure: false, proof });
    closed.push(p.n);
  }
  const lastDone = Math.max(0, ...ledger.filter((p) => p.done).map((p) => p.n));
  let skipped = null;
  for (const p of ledger) {
    if (p.done || p.unsure || p.n > lastDone) continue;
    if (!openSteps(p).length && p.best >= half) {
      p.unsure = true;
      p.proof = `not proven; best ${p.best.toFixed(2)}; a later part is done`; // i18n-ignore text the executor reads
      closed.push(p.n);
    } else skipped ??= p;
  }
  return { closed, skipped };
}

export function moveOn(ledger, answer, min, proof, { typed = true } = {}) {
  const k = Number(String(answer?.choice ?? "").replace(/^part/, ""));
  if (!k || (answer?.probabilities?.[answer.choice] ?? 0) < min) return [];
  const closed = [];
  for (const p of ledger) {
    if (p.n >= k || p.done) continue;
    if (openSteps(p).length) break;
    if (!typed && TYPING.test(p.text.replace(/^\d+\)\s*/, ""))) continue;
    Object.assign(p, { done: true, unsure: false, proof: `the executor moved on to part ${k}; ${proof}`.slice(0, 220) }); // i18n-ignore text the executor reads
    closed.push(p.n);
  }
  return closed;
}

export function reopenLater(ledger, closedNow, wrote) {
  const proven = closedNow.filter((n) => ledger[n - 1]?.done && !ledger[n - 1]?.unsure);
  if (wrote || !proven.length) return [];
  const first = Math.min(...proven);
  const reopened = [];
  for (const p of ledger) {
    if (p.n <= first || !p.done || p.kept || p.confirmed || closedNow.includes(p.n)) continue;
    Object.assign(p, { done: false, unsure: false, proof: "", best: 0 });
    for (const s of p.steps ?? []) Object.assign(s, { done: false, unsure: false, tries: 0 });
    reopened.push(p.n);
  }
  return reopened;
}

export function missingBeforeLast(ledger) {
  return ledger.filter((p) => !p.done && !p.unsure && p.n !== ledger.length);
}

export function partsView(ledger) {
  return ledger.map((p) => ({ n: p.n, text: p.text, done: p.done, unsure: Boolean(p.unsure),
    ...(p.steps ? { steps: p.steps.map((s) => ({ text: s.text, done: s.done, unsure: s.unsure })) } : {}) }));
}

const PRESS = /^(?:press|click|tap|hit|push|apret\p{L}*|presion\p{L}*|toc\p{L}*|clicke\p{L}*|puls\p{L}*|hac\p{L}* click)\s+(?:on\s+|en\s+)?(?:the\s+|el\s+|la\s+)?(?:(?:button|link|botón|enlace)\s+)?["'“]?(.+?)["'”]?(?:\s+(?:button|link|botón|enlace))?\s*\.?$/iu; // i18n-ignore words of a goal
const MORE = /,|;|\b(?:and|then|until|after|y|luego|después|hasta)\b/iu; // i18n-ignore words of a goal
const PRESSED = /\b(?:pressed|clicked|tapped|apretad\p{L}*|presionad\p{L}*|tocad\p{L}*|clickead\p{L}*|pulsad\p{L}*)/iu; // i18n-ignore words of a goal
export const asksToType = (text) => TYPING.test(String(text ?? "").replace(/^\s*\d+\)\s*/, ""));
const TYPING = /^(?:type|enter|write|input|fill|search|look up|busc\p{L}*|escrib\p{L}*|ingres\p{L}*|tipe\p{L}*|complet\p{L}*|llen\p{L}*)\b/iu; // i18n-ignore words of a goal
const plain = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

export function pressedPart(ledger, el, proof) {
  const p = currentPart(ledger);
  if (!p || p.check || p.steps || !el?.name || (p.doneWhen && !PRESSED.test(p.doneWhen))) return null;
  const ask = p.text.replace(/^\d+\)\s*/, "");
  const pressOnly = Boolean(p.doneWhen) && !MORE.test(p.doneWhen) && p.doneWhen.split(/\s+/).length <= 6;
  if (!pressOnly && MORE.test(ask)) return null;
  const want = plain(PRESS.exec(ask)?.[1]);
  const name = plain(el.name);
  const whole = want.length >= 3 && ` ${name} `.includes(` ${want} `);
  if (!whole && !(pressOnly && sameThing(want, name))) return null;
  Object.assign(p, { done: true, proof });
  return p;
}

const FILLER = new Set(["button", "link", "that", "which", "with", "from", "this", "botón", "boton", "enlace", "este", "esta", "que"]); // i18n-ignore words of a goal
const stems = (s) => new Set(s.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !FILLER.has(w)).map((w) => w.slice(0, 5)));

function sameThing(want, name) {
  const of = stems(name);
  if (of.size < 2) return false;
  return [...stems(want)].filter((w) => of.has(w)).length >= 2;
}
