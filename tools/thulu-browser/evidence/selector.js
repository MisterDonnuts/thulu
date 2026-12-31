import { t } from "../i18n.js";
import { getElementAt } from "../lib/dom.js";

function describe(el, generatedId) {
  const IMPLICIT = { a: "link", button: "button", select: "combobox", textarea: "textbox", h1: "heading",
    h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", img: "img", summary: "button" };
  const INPUT_ROLE = { button: "button", submit: "button", reset: "button", checkbox: "checkbox", radio: "radio",
    range: "slider", search: "searchbox", email: "textbox", tel: "textbox", text: "textbox", url: "textbox",
    number: "spinbutton", password: "textbox" };
  const tag = el.tagName.toLowerCase();
  const attr = (n) => (el.getAttribute(n) || "").trim();
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();

  let role = attr("role");
  if (!role && tag === "input") role = INPUT_ROLE[(attr("type") || "text").toLowerCase()] || "";
  if (!role && tag === "a" && !el.hasAttribute("href")) role = "";
  else if (!role) role = IMPLICIT[tag] || "";

  const labelledBy = attr("aria-labelledby").split(/\s+/).filter(Boolean)
    .map((id) => clean(document.getElementById(id)?.textContent)).join(" ");
  const labelFor = el.id ? clean(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) : "";
  const wrapping = clean(el.closest("label")?.textContent);
  const name = clean(attr("aria-label") || labelledBy || labelFor || wrapping ||
    (["input", "textarea", "select"].includes(tag) ? "" : el.textContent) ||
    attr("title") || attr("alt") || attr("placeholder") || (tag === "input" ? attr("value") : ""));

  const generated = (id) => new RegExp(generatedId, "i").test(id);
  const path = [];
  const unique = () => {
    const found = document.querySelectorAll(path.join(" > "));
    return found.length === 1 && found[0] === el;
  };
  for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
    if (n !== el && n.id && !generated(n.id)) { path.unshift(`#${CSS.escape(n.id)}`); break; }
    const t = n.tagName.toLowerCase();
    const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
    let seg = same.length > 1 ? `${t}:nth-of-type(${same.indexOf(n) + 1})` : t;
    if (n === el && t === "input" && attr("type")) seg += `[type="${attr("type").toLowerCase()}"]`;
    path.unshift(seg);
    if (unique()) break;
  }

  let scope = "";
  if (role && name && document.querySelectorAll(tag).length > 1) {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const title = a.querySelector("h1, h2, h3, h4, h5, h6, [class*='title'], [class*='name']");
      const lines = [title?.innerText ?? "", ...String(a.innerText ?? "").split("\n")].map(clean).filter((l) => l && l !== name);
      const line = lines.find((l) => (l.match(/\p{L}/gu) || []).length >= 4)?.slice(0, 40).trim();
      if (!line) continue;
      const box = `${a.tagName.toLowerCase()}:has-text(${JSON.stringify(line)}):has(${tag})`;
      scope = `${box}:not(:has(${box}))`;
      break;
    }
  }
  let part = "";
  for (let a = el.parentElement; a; a = a.parentElement) {
    const t = a.tagName.toLowerCase();
    if (t.includes("-") && !/^(?:ion|mat|mdc|cdk|ng|fa|sl|md|mwc|vaadin|paper|iron)-/.test(t)) { part = t; break; }
  }
  const pic = name ? null : el.querySelector("ion-icon[name], ion-icon[src]");
  const drawn = pic?.getAttribute("name") || pic?.getAttribute("src")?.split("/").pop() || "";
  const drawing = !drawn || /\b(?:play|pause|resume|stop|mute|unmute)\b/i.test(drawn) ? ""
    : `${tag}:has(ion-icon[${pic.hasAttribute("name") ? "name=" : "src$="}${JSON.stringify(drawn)}])`;
  const own = tag.includes("-") ? ["tab", "value", "href", "name"].map((n) => [n, attr(n)]).filter(([, v]) => v) : [];
  return {
    tag, role, name: name.slice(0, 120), id: el.id || "", scope, own, part, drawing,
    testid: attr("data-testid") || attr("data-test-id") || attr("data-test") || attr("data-qa") || attr("data-cy"),
    testidAttr: ["data-testid", "data-test-id", "data-test", "data-qa", "data-cy"].find((a) => el.hasAttribute(a)) || "",
    nameAttr: attr("name"), placeholder: attr("placeholder"), ariaLabel: attr("aria-label"),
    text: clean(el.textContent).slice(0, 80), cssPath: path.join(" > "),
  };
}

const q = (s) => JSON.stringify(s);

const GENERATED_ID = /(^|[-_:])(\d+|r\d+|[a-f0-9]{8,})([-_:]|$)|^:|^(ember|mui|react|headlessui)/i;

export function candidates(d) {
  const out = [];
  if (d.testid) out.push(`[${d.testidAttr}=${q(d.testid)}]`);
  if (d.role && d.name) out.push(`role=${d.role}[name=${q(d.name)}]`);
  for (const [n, v] of d.own ?? []) out.push(`${d.tag}[${n}=${q(v)}]`);
  if (d.ariaLabel) out.push(`${d.tag}[aria-label=${q(d.ariaLabel)}]`);
  if (d.nameAttr) out.push(`${d.tag}[name=${q(d.nameAttr)}]`);
  if (d.placeholder) out.push(`${d.tag}[placeholder=${q(d.placeholder)}]`);
  if (d.id && !GENERATED_ID.test(d.id)) {
    if (d.part) out.push(`${d.part} #${cssEscape(d.id)}`);
    out.push(`#${cssEscape(d.id)}`);
  }
  if (d.drawing) {
    if (d.part) out.push(`${d.part} ${d.drawing}`);
    out.push(d.drawing);
  }
  if (d.text && d.text.length <= 60 && !["input", "textarea", "select"].includes(d.tag)) out.push(`text=${q(d.text)}`);
  if (d.text && d.text.length <= 60 && d.tag.includes("-")) out.push(`${d.tag}:has-text(${q(d.text)})`);
  if (d.scope && d.role && d.name) out.push(`${d.scope} >> role=${d.role}[name=${q(d.name)}]`);
  if (d.role && d.name) out.push(`role=${d.role}[name=${q(d.name)}] >> visible=true`);
  if (d.text && d.text.length <= 60 && !["input", "textarea", "select"].includes(d.tag)) out.push(`${d.tag}:has-text(${q(d.text)}) >> visible=true`);
  if (d.cssPath) out.push(d.cssPath);
  return out;
}

function cssEscape(s) {
  return s.replace(/([^a-zA-Z0-9_-])/g, "\\$1").replace(/^(\d)/, "\\3$1 ");
}

export function identity(el) {
  const text = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const name = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name")
    || (["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) ? "" : el.innerText || el.textContent) || el.getAttribute("title") || "";
  return `${el.tagName.toLowerCase()}|${el.getAttribute("role") ?? ""}|${el.getAttribute("type") ?? ""}|${text(name)}`.slice(0, 160);
}

export async function stableSelector(page, handle) {
  const [best] = await stableSelectors(page, handle, 1);
  return best;
}

export async function stableSelectors(page, handle, max = 3) {
  const d = await handle.evaluate(describe, GENERATED_ID.source);
  const out = [];
  for (const sel of candidates(d)) {
    try {
      const loc = page.locator(sel);
      if ((await loc.count()) !== 1) continue;
      if (await loc.evaluate((node, h) => node === h, handle)) out.push(sel);
      if (out.length >= max) break;
    } catch {
    }
  }
  if (!out.length) throw new Error(t("errors.no_unique_selector", { tag: d.tag }));
  return out;
}

export async function pointAt(page, ref) {
  if (ref.index !== undefined && ref.index !== null) return stableSelector(page, await getElementAt(page, ref.index));
  const sel = ref.selector || ref.target;
  if (!sel) throw new Error(t("errors.index_or_selector"));
  return sel;
}
