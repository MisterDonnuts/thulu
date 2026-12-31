import { sameValue } from "../../lib/same-value.js";

export const prob = (a) => a?.probabilities?.[a.choice] ?? 0;

export function candidateValues(goal, values = {}, secrets = []) {
  const out = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (v !== "" && v !== null && v !== undefined) out[k] = { value: String(v), secret: false };
  }
  for (const k of secrets || []) out[k] = { value: "", secret: true };
  const quoted = [...String(goal).matchAll(/["“«']([^"”»']{1,120})["”»']/g)].map((m) => m[1]);
  quoted.forEach((q, i) => {
    if (!Object.values(out).some((o) => o.value === q)) out[`quoted_${i + 1}`] = { value: q, secret: false };
  });
  quantities(goal).forEach((q, i) => {
    if (!Object.values(out).some((o) => o.value === q)) out[`quantity_${i + 1}`] = { value: q, secret: false };
  });
  [...String(goal).matchAll(TYPED_NUMBER), ...String(goal).matchAll(SET_TO)].map((m) => m[1]).forEach((q, i) => {
    if (!Object.values(out).some((o) => o.value === q)) out[`number_${i + 1}`] = { value: q, secret: false };
  });
  const amounts = String(goal).split(/(?:^|\s)\d+\)\s*/).flatMap((part) => {
    const lead = LEAD_AMOUNT.exec(part.trim());
    const sum = [...part.matchAll(SUM)].flatMap((m) => [m[1], m[2]]);
    return [...(lead && !NAMES.test(lead[1]) ? [lead[2]] : []), ...sum];
  });
  amounts.filter((q) => !Object.values(out).some((o) => o.value === q)).forEach((q, i) => {
    out[`amount_${i + 1}`] = { value: q, secret: false };
  });
  [...String(goal).matchAll(TYPED_TEXT)].map((m) => m[1].trim().replace(/^(?:\p{L}+\s+){1,2}(\d[\d-]*)$/u, "$1")).filter((q) => q.length >= 2).forEach((q, i) => {
    if (!Object.values(out).some((o) => o.value === q)) out[`text_${i + 1}`] = { value: q, secret: false };
  });
  [...String(goal).matchAll(DATE_OR_TIME)].map((m) => m[0]).filter(realDate).forEach((q, i) => {
    if (!Object.values(out).some((o) => o.value === q || o.value.includes(q))) out[`date_${i + 1}`] = { value: q, secret: false };
  });
  return out;
}

export function partValues(text) {
  return Object.values(candidateValues(String(text ?? "").replace(/^\s*\d+\)\s*/, ""))).map((v) => v.value);
}

export function valueShown(value, { typed, obs }) {
  const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const want = norm(value);
  if (!want || [...typed].some((x) => norm(x) === want)) return true;
  let url = obs.url ?? "";
  try { url = decodeURIComponent(url.replace(/\+/g, " ")); } catch { }
  return [obs.text, url, ...obs.elements.map((e) => e.value)].some((w) => norm(w).includes(want));
}

function realDate(s) {
  const d = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s);
  if (!d) return true;
  const [a, b, y] = [Number(d[1]), Number(d[2]), d[3]];
  if (d[1].length === 4) return b >= 1 && b <= 12 && Number(y) >= 1 && Number(y) <= 31 && a >= 1900 && a <= 2199;
  const year = y.length === 2 ? 2000 : Number(y);
  if (y.length === 3 || year < 1900 || year > 2199 || /\./.test(s) && y.length !== 4) return false;
  return a >= 1 && b >= 1 && (a <= 12 && b <= 31 || b <= 12 && a <= 31);
}

const TYPED_TEXT = /\b(?:type|enter|write|(?<!\b(?:the|an?|this|that|each|number|text|email|search)\s)input|search(?:\s+\p{L}+){0,2}?\s+for|look\s+up|escrib\p{L}*|ingres\p{L}*|tipe\p{L}*|busc\p{L}*)\s+(?!(?:the|a|an|your|my|it|them|some|el|la|los|las|un|una|tu|su|al|con|en|to|into|via|with|as|on|at|in|de|del|por|para|field|fields|box|area)\b)(?!\d+\))(?!["“«'])([^\s,;"“«'][^,;"“«']{0,58}?)(?=\s+(?:as|in|into|on|under|como|en|and|then|y|luego)\b|[,;]|\.(?:\s|$)|\s+\d+\)|$)/giu; // i18n-ignore words of a goal
const LEAD_AMOUNT = /^(\p{L}+)\s+\$?(\d+(?:[.,]\d+)?)(?=\s*$|\s+(?:from|to|into|in|on|at|for|dollars?|usd|eur|euros?|pesos?|units?|de|a|en|al|desde|d[oó]lares)\b)/iu; // i18n-ignore words of a goal
const NAMES = /^(?:open|go|goto|visit|click|press|tap|select|choose|pick|view|read|play|listen|watch|show|find|scroll|abr\p{L}*|ir|and\p{L}*|eleg\p{L}*|selecc\p{L}*|mir\p{L}*|le\p{L}*|reproduc\p{L}*|escuch\p{L}*|toc\p{L}*|apret\p{L}*)$/iu; // i18n-ignore words of a goal
const SUM = /(?<![\w./-])(-?\d+(?:[.,]\d+)?)(?:\s+(?:plus|minus|times|divided by|multiplied by|más|menos|por|dividido por|x)\s+|\s*[+*×÷]\s*|\s+[/-]\s+)(-?\d+(?:[.,]\d+)?)(?![\w./-])/giu; // i18n-ignore words of a goal
const SET_TO = /\b(?:set|change|update|cambi\p{L}*|configur\p{L}*|pon\p{L}*|establec\p{L}*)\s[^.;:"“]{1,40}?\s(?:to|a|en)\s+(-?\d+(?:[.,]\d+)?)(?![\w/:.-])/giu; // i18n-ignore words of a goal
const DATE_OR_TIME = /(?<![\w/.-])(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?(?![\w/-])|(?<![\w:])\d{1,2}:\d{2}\s?[ap]m\b|(?<=\b(?:at|a las|a la)\s)\d{1,2}:\d{2}(?![\w:])/gi; // i18n-ignore words of a goal

const TYPED_NUMBER = /\b(?:type|enter|write|input|fill in|escrib\p{L}*|ingres\p{L}*|tipe\p{L}*|digit\p{L}*|complet\p{L}* con)\s+(?:the\s+(?:number|value)\s+|el\s+(?:número|valor)\s+)?(-?\d+(?:[.,]\d+)?)(?![\w)])/giu; // i18n-ignore words of a goal

const UNIT = "units?|items?|pieces?|pcs|copies|packs?|boxes|unidades|unidad|piezas|cajas|ejemplares"; // i18n-ignore words of a goal

export function quantities(goal) {
  const g = String(goal);
  const found = [
    ...[...g.matchAll(new RegExp(`(?<![\\d.,])(\\d{1,4})\\s*(?:${UNIT})\\b`, "gi"))].map((m) => m[1]),
    ...[...g.matchAll(/\b(?:quantity|qty|cantidad)\s*(?:of|:|=|de)?\s*(\d{1,4})\b/gi)].map((m) => m[1]),
    ...[...g.matchAll(/(?<![\w.])x\s?(\d{1,4})\b/gi)].map((m) => m[1]),
  ];
  return [...new Set(found)];
}

export function pendingOption(obs, lastFill) {
  if (!lastFill || lastFill.secret || !lastFill.value) return null;
  const box = obs.elements.find((e) => e.role === "combobox" && e.states.includes("expanded") && sameValue(e.value, lastFill.value));
  if (!box) return null;
  return obs.elements.find((e) => ["option", "menuitem"].includes(e.role) && sameValue(e.name, lastFill.value)) ?? null;
}

export function withNameParts(values, obs) {
  const fields = obs.elements.filter((e) => e.kind === "fill").map((e) => `${e.name} ${e.placeholder ?? ""}`);
  const first = fields.some((f) => /first|given|nombre/i.test(f));
  const last = fields.some((f) => /last|family|surname|apellido/i.test(f));
  if (!first || !last) return values;
  const out = { ...values };
  for (const [k, v] of Object.entries(values)) {
    const words = v.value.trim().split(/\s+/);
    if (v.secret || words.length < 2 || words.length > 4 || /[\d@]/.test(v.value)) continue;
    out[`${k}.first`] = { value: words[0], secret: false };
    out[`${k}.last`] = { value: words.slice(1).join(" "), secret: false };
  }
  return out;
}

export function withLabeledValues(values, obs, goal) {
  const text = String(goal ?? "");
  if (!FILL_VERB.test(text)) return values;
  const have = new Set(Object.values(values).map((v) => v.value.toLowerCase()));
  const out = { ...values };
  for (const e of obs.elements.filter((x) => x.kind === "fill")) {
    const label = String(e.name ?? "").replace(/[^\p{L}\p{N} ]+/gu, " ").trim();
    const parts = label.split(/\s+/).filter(Boolean);
    if (parts.length === 0 || parts.length > 4 || label.replace(/\P{L}/gu, "").length < 4) continue;
    const at = new RegExp(`\\b${parts.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}\\b\\s*(?::|=|\\bis\\b|\\bof\\b|\\bto\\b)?\\s*["“']?([^,;"”']+?)["”']?(?=\\s*(?:,|;|\\band\\b|\\by\\b|\\.(?:\\s|$)|$|\\s+\\d+\\)))`, "iu"); // i18n-ignore words of a goal
    const m = text.match(at);
    const value = m?.[1]?.trim();
    if (!value || value.length > 60 || have.has(value.toLowerCase())) continue;
    if (parts.length === 1 && !/^[\p{Lu}\d]/u.test(value)) continue;
    out[`field_${e.id}`] = { value, secret: false };
    have.add(value.toLowerCase());
  }
  return out;
}

const FILL_VERB = /\b(?:fill|enter|type|set|write|complet\p{L}*|llen\p{L}*|escrib\p{L}*|ingres\p{L}*|carg\p{L}*)\b/iu; // i18n-ignore words of a goal

export function forgetTyped(typed, obs, values) {
  for (const [k, t] of Object.entries(typed)) {
    const el = obs.elements.find((e) => e.id === t.el);
    const v = values[k];
    if (t.sent) continue;
    const holds = el && t.url === obs.url && (v?.secret ? Boolean(el.value) : sameValue(el.value, v?.value));
    if (holds) continue;
    if (t.submitted) t.sent = true;
    else delete typed[k];
  }
}

export function pending(A, { obs, values, typed, selects }, min) {
  const out = [];
  for (const [k, v] of Object.entries(values)) {
    const a = A[`bind:${k}`];
    if (!a || a.choice === "none" || prob(a) < min) continue;
    const el = obs.elements.find((e) => e.id === a.choice);
    if (!el) continue;
    if (typed[k]?.sent) continue;
    const holds = v.secret ? typed[k]?.el === el.id && el.value : sameValue(el.value, v.value);
    if (!holds) out.push({ type: "fill", el, key: k, v, p: prob(a) });
  }
  for (const el of selects) {
    const a = A[`option:${el.id}`];
    if (!a || a.choice === "keep" || prob(a) < min) continue;
    const opt = el.options[Number(a.choice.slice(1))];
    if (opt && opt !== el.value) out.push({ type: "select", el, opt, p: prob(a) });
  }
  const best = new Map();
  for (const f of out) if (!best.has(f.el.id) || f.p > best.get(f.el.id).p) best.set(f.el.id, f);
  return out.filter((f) => best.get(f.el.id) === f);
}

export function standaloneSelects(fills, obs, target) {
  const hasFields = (form) => form >= 0 && obs.elements.some((e) => e.kind === "fill" && e.form === form);
  return fills.filter((f) => f.type === "select" && !hasFields(f.el.form) && !(target && target.form >= 0 && target.form === f.el.form));
}
