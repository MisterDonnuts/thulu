import { partValues } from "./values.js";

const DIALOG = /\b(?:dialog|alert|prompt|pop-?up|di[aá]logo|aviso|ventana emergente)\b|\b(?:js|javascript|browser)\s+confirm\b|\bconfirm(?:ation)?\s+(?:dialog|box|window|pop-?up)\b/iu; // i18n-ignore words of a goal
const REFUSE = /\b(?:cancel|dismiss|decline|reject|close|cancel[aá]\p{L}*|rechaz\p{L}*|descart\p{L}*|cerr[aá]\p{L}*)\s+(?:(?:the|that|this|el|la|ese|esa)\s+)?(?:(?:js|javascript|browser|confirmation)\s+)?(?:it|lo|la|dialog|alert|confirm|prompt|pop-?up|box|di[aá]logo|aviso)\b|\b(?:click|press|tap|choose|hit|apret\p{L}*|toc\p{L}*|eleg\p{L}*)\s+(?:on\s+)?["'“]?(?:cancel|cancelar|no|dismiss)["'”]?(?=[\s.,]|$)/iu; // i18n-ignore words of a goal

export function dialogPlan(part) {
  const text = String(part ?? "");
  if (!DIALOG.test(text)) return null;
  if (REFUSE.test(text)) return { accept: false };
  const [value] = partValues(text);
  return value !== undefined ? { accept: true, text: value } : null;
}

const ERROR_SAID = /\b(error|errors|failed|fail|try again|went wrong|could not|couldn't|unable|unavailable|oops)\b|\b(algo sali[oó] mal|intent[aá] de nuevo|no se pudo)\b/i; // i18n-ignore words a page shows

export function recovering(step) {
  return Boolean(step && (step.refused?.some((r) => r.status >= 500) || step.said?.some((m) => ERROR_SAID.test(m))));
}

export function siteFact(step, answer) {
  return `${step.summary.slice(0, 120)} on ${step.url}${answer}`.slice(0, 300); // i18n-ignore text the executor reads
}

export function pageAnswer({ said = [], refused = [], kept = [], inert = false, dialogs = [] }) {
  let out = "";
  for (const d of dialogs) out += ` → a ${d.type} dialog said "${d.message}" and was ${d.accept ? `accepted${d.text ? ` with "${d.text}"` : ""}` : "dismissed"}`; // i18n-ignore text the executor reads
  if (inert) out += " → the page did not react: nothing on it changed and no request was made"; // i18n-ignore text the executor reads
  if (kept.length) out += ` → ${kept.map((k) => `field ${k.el} shows "${k.shows}", not "${k.typed}"`).join("; ")}`; // i18n-ignore text the executor reads
  if (said.length) out += ` → page showed: ${said.map((m) => `"${m}"`).join(" ")}`; // i18n-ignore text the executor reads
  if (refused.length) out += ` → server refused: ${refused.map((r) => `${r.method} ${r.path} ${r.status}${r.body ? ` ${r.body}` : ""}`).join("; ")}`; // i18n-ignore text the executor reads
  return out;
}
