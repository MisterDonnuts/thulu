import { createHash } from "node:crypto";

const SHAPED = "a,button,input,select,textarea,form,nav,main,header,footer,aside,dialog,h1,h2,h3,table,[role],[data-testid]";
const MAX_TOKENS = 2000;

function tokensIn({ selector, max }) {
  const out = new Set();
  for (const el of document.querySelectorAll(selector)) {
    if (out.size >= max) break;
    const box = el.getBoundingClientRect();
    if (!box.width && !box.height) continue;
    const role = el.getAttribute("role");
    const type = el.tagName === "INPUT" ? el.getAttribute("type") || "text" : "";
    const id = el.getAttribute("data-testid");
    out.add(`${el.tagName.toLowerCase()}${role ? `[${role}]` : ""}${type ? `:${type}` : ""}${id ? `#${id}` : ""}`);
  }
  return [...out].sort();
}

export function fingerprint(tokens) {
  return createHash("sha1").update(tokens.join("\n")).digest("hex").slice(0, 16);
}

export async function pageShape(page) {
  const tokens = await page.evaluate(tokensIn, { selector: SHAPED, max: MAX_TOKENS });
  return { url: page.url(), title: await page.title(), fingerprint: fingerprint(tokens) };
}

export class PageTrail {
  #page;
  entries = [];

  constructor(page) {
    this.#page = page;
  }

  async after(step, index) {
    let shape;
    try {
      shape = await pageShape(this.#page);
    } catch {
      return;
    }
    if (!/^https?:/.test(shape.url)) return;
    const last = this.entries.at(-1);
    if (last && last.url === shape.url && last.fingerprint === shape.fingerprint) return;
    const via = { kind: step.kind, ...(step.target ? { target: step.target } : {}), ...(step.key ? { key: step.key } : {}) };
    this.entries.push({ step: index, ...shape, via });
  }
}
