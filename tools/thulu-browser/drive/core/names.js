import { prob } from "./values.js";

export const words = (s) => ` ${String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

export const goalWords = (text) => words(String(text ?? "").replace(/^\s*\d+\)\s*/, "").replace(/\s\d+\)\s/g, " "));

export const namesIn = (said, e) => {
  const n = words(e.name).trim();
  return (n.length >= 3 || /^\d+$/.test(n)) && said.includes(` ${n} `);
};

export function namedTarget(answer, clickables, text, below) {
  if (!answer?.choice || prob(answer) >= below) return null;
  const said = goalWords(text);
  const named = clickables.filter((e) => namesIn(said, e));
  if (!named.length || named.some((e) => e.id === answer.choice)) return null;
  const p = (e) => answer.probabilities?.[e.id] ?? 0;
  const best = named.reduce((a, b) => (p(b) > p(a) ? b : a));
  return p(best) > 0 ? best : null;
}

const KEYS = { tab: "Tab", escape: "Escape", esc: "Escape", space: "Space", spacebar: "Space", backspace: "Backspace", delete: "Delete", home: "Home", end: "End", "page down": "PageDown", "page up": "PageUp", "arrow up": "ArrowUp", "arrow down": "ArrowDown", "arrow left": "ArrowLeft", "arrow right": "ArrowRight", "up arrow": "ArrowUp", "down arrow": "ArrowDown", "left arrow": "ArrowLeft", "right arrow": "ArrowRight", enter: "Enter", return: "Enter" }; // i18n-ignore key names
const ALWAYS_KEYS = new Set(["escape", "esc", "backspace", "page down", "page up", "arrow up", "arrow down", "arrow left", "arrow right", "up arrow", "down arrow", "left arrow", "right arrow"]); // i18n-ignore key names
const KEY_SAID = new RegExp(`\\b(?:press|hit|tap|apret\\p{L}*|toc\\p{L}*|puls\\p{L}*)\\s+(the\\s+)?(la\\s+tecla\\s+)?(${Object.keys(KEYS).sort((a, b) => b.length - a.length).join("|")})(\\s+key|\\s+tecla)?\\b`, "iu"); // i18n-ignore words of a goal

export function namedKey(part) {
  const m = String(part ?? "").match(KEY_SAID);
  if (!m) return null;
  const name = m[3].toLowerCase().replace(/\s+/g, " ");
  const said = m[2] || m[4] || ALWAYS_KEYS.has(name) || (name === "tab" && !m[1]);
  return said ? KEYS[name] : null;
}
