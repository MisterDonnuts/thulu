import { INTERACTIVE_SELECTOR, scrollMain } from "../../lib/dom.js";
import { iconOf } from "../../lib/icon.js";

const EXTRA = ['[role="tab"]', '[role="menuitem"]', '[role="checkbox"]', '[role="option"]', '[role="switch"]',
  '[role="combobox"]', '[role="textbox"]', "summary", "label[for]", "[onclick]", "[tabindex]:not([tabindex='-1'])"];
export const OBSERVE_SELECTOR = [INTERACTIVE_SELECTOR, ...EXTRA].join(", ");

export async function observe(page, { maxElements = 200, maxText = 2500 } = {}) {
  const look = ({ sel, maxElements, maxText }) => {
    const FIELD = "input:not([type='hidden']), textarea, select, [contenteditable='true']"; // i18n-ignore CSS selector
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const inner = new Map();
    const candidates = [];
    const bare = new Set();
    const picked = new Set();
    const switches = new Map();
    const SWITCH = /switch|toggl|caret|expand|collaps|chevron|arrow/i;
    const clickableBare = (el) => {
      if (el.tagName === "TH") return el.closest("table")?.rows.length > 1 && clean(el.textContent).length <= 40;
      if (getComputedStyle(el).cursor !== "pointer" || (el.parentElement && getComputedStyle(el.parentElement).cursor === "pointer")) return false;
      const text = clean(el.innerText);
      const item = el.parentElement?.closest("[aria-expanded]");
      if (!text && item && SWITCH.test(String(el.className?.baseVal ?? el.className)) && !el.querySelector(sel)) {
        const what = clean(item.innerText).slice(0, 60);
        if (!what) return false;
        switches.set(el, `${item.getAttribute("aria-expanded") === "true" ? "Collapse" : "Expand"} ${what}`); // i18n-ignore text the executor reads
        return true;
      }
      const box = text ? null : el.getBoundingClientRect();
      const drawn = box && box.width >= 8 && box.height >= 8 && box.width <= 80 && box.height <= 80
        && (el.querySelector("svg, img, i, ion-icon") || el.title || ["svg", "IMG", "ION-ICON"].includes(el.tagName));
      if (!drawn && !(text.length > 0 && text.length <= 60) || el.querySelector(sel)) return false;
      for (let a = el.parentElement || el.getRootNode().host; a; a = a.parentElement || a.getRootNode().host) {
        if (picked.has(a)) return false;
      }
      return true;
    };
    const collect = (root) => {
      for (const el of root.querySelectorAll("*")) {
        el.removeAttribute("data-thulu-id");
        const hit = el.matches(sel);
        if (hit) { candidates.push(el); picked.add(el); }
        else if (clickableBare(el)) { candidates.push(el); bare.add(el); picked.add(el); }
        const sr = el.shadowRoot;
        if (!sr) continue;
        if (!hit && !sr.querySelector(FIELD) && !el.querySelector(sel)) {
          const control = sr.querySelector(sel);
          if (control) { candidates.push(el); picked.add(el); inner.set(el, control); continue; }
        }
        collect(sr);
      }
    };
    collect(document);
    const IMPLICIT = { a: "link", button: "button", select: "combobox", textarea: "textbox", summary: "button", th: "columnheader" };
    const INPUT_ROLE = { button: "button", submit: "button", reset: "button", checkbox: "checkbox", radio: "radio",
      range: "slider", search: "searchbox", number: "spinbutton", image: "button" };
    const aboveText = (el) => {
      for (let a = el, i = 0; a && a !== document.body && i < 8; a = a.parentElement, i++) {
        if (a !== el && a.querySelectorAll(FIELD).length > 1) break;
        const prev = a.previousElementSibling;
        if (!prev || prev.querySelector(FIELD) || prev.matches(FIELD) || /placeholder/i.test(prev.className)) continue;
        const text = clean(prev.innerText);
        if (text === el.getAttribute("placeholder")) continue;
        if (text && text.length <= 40 && (text.match(/\p{L}/gu) || []).length >= 2) return text;
      }
      return "";
    };
    const NOISE = new Set(["btn", "button", "nav", "link", "item", "icon", "fas", "far", "fab", "svg", "inline", "active", "show", "base", "clear", "round", "toolbar", "activatable", "focusable", "hydrated",
      "col", "row", "flex", "text", "ng", "mat", "ion", "ripple", "small", "large", "primary", "secondary", "outline", "light", "dark"]);
    const besideText = (el) => {
      for (const dir of ["nextSibling", "previousSibling"]) {
        let text = "";
        for (let n = el[dir]; n && text.length < 60; n = n[dir]) {
          if (n.nodeType === 1 && (n.tagName === "BR" || n.matches("input, select, textarea, button") ||
            getComputedStyle(n).display === "block")) break;
          if (n.nodeType === 1 || n.nodeType === 3) text += ` ${n.textContent}`;
        }
        if (clean(text)) return clean(text).slice(0, 60);
      }
      return "";
    };
    const WORDS_OF_STATE = new Set(["play", "pause", "resume", "mute", "unmute", "expand", "collapse", "show", "hide"]); // i18n-ignore words of markup
    const landmarks = new Map();
    const placeOf = (el) => {
      for (let a = el.parentElement || hostOf(el); a && a !== document.body; a = a.parentElement || hostOf(a)) {
        if (!landmarks.has(a)) {
          const r = a.getBoundingClientRect();
          const tag = a.tagName.toLowerCase();
          const role = a.getAttribute("role");
          const pinned = ["fixed", "sticky"].includes(getComputedStyle(a).position);
          let place = "";
          if (tag === "dialog" || role === "dialog" || role === "alertdialog") place = modal ? "" : "in the dialog"; // i18n-ignore text the executor reads
          else if ((pinned || ["ion-footer", "ion-header", "ion-tab-bar", "ion-toolbar"].includes(tag)) && r.width >= innerWidth * 0.5 && r.height > 0 && r.height <= innerHeight * 0.4) {
            if (r.bottom >= innerHeight * 0.85 && r.top >= innerHeight * 0.5) place = "in the bar at the bottom of the screen"; // i18n-ignore text the executor reads
            else if (r.top <= innerHeight * 0.15) place = "in the bar at the top of the screen"; // i18n-ignore text the executor reads
          }
          landmarks.set(a, place);
        }
        if (landmarks.get(a)) return landmarks.get(a);
      }
      return "";
    };
    const vh = window.innerHeight;
    const shownBox = (n) => {
      const b = n.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && n.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    const modal = [...document.querySelectorAll('[aria-modal="true"], dialog:modal')].filter(shownBox).at(-1);
    const POPUP = '[role="listbox"], [role="menu"], [role="option"], [role="menuitem"], .cdk-overlay-pane, .MuiPopover-root';
    const hostOf = (n) => n.getRootNode()?.host;
    const within = (box, n) => { for (let x = n; x; x = hostOf(x)) if (box.contains(x)) return true; return false; };
    const covered = (el, r) => {
      const hit = el.getRootNode().elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit) return false;
      const self = hostOf(el) ?? el;
      if (el === hit || el.contains(hit) || hit.contains(el) || self === hit || self.contains(hit) || hit.contains(self)) return false;
      return hit.closest("label")?.control !== el;
    };
    const seen = new Set();
    const out = [];
    const nodes = [];
    for (const el of candidates) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.closest('[aria-hidden="true"], [inert]') || (modal && !within(modal, el) && !el.closest(POPUP))) continue;
      if (el.tagName === "LABEL") continue;
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      const hiddenInput = el.tagName === "INPUT" && ["checkbox", "radio"].includes(el.type) && (r.width < 2 || st.opacity === "0");
      if (!hiddenInput && (r.width < 2 || r.height < 2 || st.visibility === "hidden" || st.display === "none")) continue;
      if (!hiddenInput && el.checkVisibility && !el.checkVisibility({ opacityProperty: true })) continue;
      if (!hiddenInput && (r.bottom + scrollY <= 0 || r.right + scrollX <= 0 || /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(st.clip)
        || /inset\(50%\)/.test(st.clipPath))) continue;
      const tag = el.tagName.toLowerCase();
      const attr = (n) => (el.getAttribute(n) || "").trim();
      const type = (attr("type") || (tag === "input" ? "text" : "")).toLowerCase();
      const control = inner.get(el);
      const link = tag === "a" ? el : control?.tagName === "A" && control.hasAttribute("href") ? control : null;
      const role = attr("role") || (control ? control.getAttribute("role") || (link ? "link" : "button")
        : tag === "input" ? INPUT_ROLE[type] || "textbox" : IMPLICIT[tag] || (bare.has(el) ? "clickable" : "generic"));
      const host = el.getRootNode()?.host;
      const labelledBy = attr("aria-labelledby").split(/\s+/).filter(Boolean)
        .map((id) => clean(document.getElementById(id)?.textContent)).join(" ");
      const labelFor = el.id ? clean(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) : "";
      const field = ["input", "textarea", "select"].includes(tag);
      const name = clean(switches.get(el) || attr("aria-label") || labelledBy || labelFor || clean(el.closest("label")?.textContent) ||
        (field ? "" : el.innerText || el.textContent) || attr("title") || attr("alt") ||
        (tag === "input" && INPUT_ROLE[type] === "button" ? attr("value") : "") ||
        (host ? clean(host.getAttribute("aria-label") || host.getAttribute("label") || host.innerText) : "") ||
        (["checkbox", "radio"].includes(type) ? besideText(el) : "") || (field ? aboveText(el) : "")).slice(0, 90);
      const states = [];
      const either = (n) => attr(n) || (control?.getAttribute(n) || "").trim();
      if (el.disabled || control?.disabled || either("aria-disabled") === "true") states.push("disabled");
      const box = ["checkbox", "radio"].includes(type) || ["checkbox", "radio", "switch", "menuitemcheckbox"].includes(role);
      if (el.indeterminate || either("aria-checked") === "mixed") states.push("partly checked"); // i18n-ignore text the executor reads
      else if (el.checked || either("aria-checked") === "true") states.push("checked");
      else if (box) states.push("not checked"); // i18n-ignore text the executor reads
      if (either("aria-selected") === "true") states.push("selected");
      if (attr("aria-expanded") === "true") states.push("expanded");
      if (el.required || attr("aria-required") === "true") states.push("required");
      if (attr("aria-invalid") === "true") states.push("invalid");
      if (document.activeElement === el) states.push("focused");
      if (!hiddenInput && r.bottom > 0 && r.top < vh && covered(el, r)) states.push("covered");
      let value = "";
      let options;
      if (tag === "select") {
        value = clean(el.selectedOptions?.[0]?.textContent);
        options = [...el.options].slice(0, 60).map((o) => clean(o.textContent)).filter(Boolean);
      } else if (field && !["checkbox", "radio", "button", "submit", "reset"].includes(type)) {
        const hidden = type === "password" || el.hasAttribute("data-thulu-secret");
        value = hidden && el.value ? "•••" : String(el.value || "").slice(0, 500);
      } else if (el.isContentEditable) {
        value = clean(el.textContent).slice(0, 60);
      }
      let href = "";
      let external = false;
      if (link?.href) {
        try {
          const u = new URL(link.href);
          href = u.host === location.host ? u.pathname + u.search : u.host + u.pathname;
          const site = (h) => h.split(".").slice(/\.(co|com|org|net|gob|gov|edu)\.[a-z]{2}$/.test(h) ? -3 : -2).join(".");
          external = /^https?:$/.test(u.protocol) && site(u.hostname) !== site(location.hostname);
        } catch {}
      }
      const fillable = (tag === "input" && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"].includes(type))
        || tag === "textarea" || el.isContentEditable || ["textbox", "searchbox", "combobox"].includes(role) && tag !== "select" && tag !== "button";
      const kind = tag === "select" ? "select" : fillable ? "fill" : "click";
      let marked = "";
      let icon = "";
      if ((name.match(/\p{L}/gu) || []).length < 3) {
        icon = iconOf(el);
        const words = new Set();
        for (const n of [el, ...el.querySelectorAll("i, svg, span, img, use")].slice(0, 6)) {
          const src = [n.getAttribute("data-test"), n.getAttribute("data-testid"), n.getAttribute("data-qa"), n.id,
            n.getAttribute("class"), n.getAttribute("href")?.startsWith("#") ? n.getAttribute("href") : ""].join(" ");
          for (const w of src.split(/[^\p{L}]+/u)) {
            const lw = w.toLowerCase();
            if (lw.length >= 3 && !NOISE.has(lw) && !(icon && WORDS_OF_STATE.has(lw))) words.add(lw);
          }
        }
        marked = [...words].slice(0, 4).join(" ");
      }
      const id = `e${out.length + 1}`;
      const form = document.forms.length ? [...document.forms].indexOf(el.closest("form")) : -1;
      el.setAttribute("data-thulu-id", id);
      out.push({ id, tag, role, name, type, value, placeholder: attr("placeholder"), href, marked, ...(icon ? { icon } : {}), states, options,
        inView: r.bottom > 0 && r.top < vh, above: r.bottom <= 0, kind, form, ...(external ? { external } : {}) });
      nodes.push(el);
      if (out.length >= maxElements * 3) break;
    }
    if (out.length > maxElements) {
      const keep = new Set([...out.filter((e) => e.inView), ...out.filter((e) => !e.inView)].slice(0, maxElements));
      for (let i = out.length - 1; i >= 0; i--) {
        if (keep.has(out[i])) continue;
        nodes[i].removeAttribute("data-thulu-id");
        out.splice(i, 1);
        nodes.splice(i, 1);
      }
    }
    const count = {};
    out.forEach((e) => { const k = `${e.role}|${e.name}`; count[k] = (count[k] || 0) + 1; });
    const namesakes = new Map();
    out.forEach((e, i) => { const k = `${e.role}|${e.name}`; namesakes.set(k, [...(namesakes.get(k) ?? []), nodes[i]]); });
    out.forEach((e, i) => {
      const alone = count[`${e.role}|${e.name}`] < 2;
      const place = !alone || (e.name.match(/\p{L}/gu) || []).length < 3 ? placeOf(nodes[i]) : "";
      if (place) e.place = place;
      if (alone) return;
      const twins = namesakes.get(`${e.role}|${e.name}`);
      let short = null;
      for (let a = nodes[i].parentElement; a && a !== document.body; a = a.parentElement) {
        const own = e.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const t = clean(clean(a.innerText).replace(new RegExp(`(^|\\s)${own}(?=\\s|$)`), "$1")).trim();
        const letters = (t.match(/\p{L}/gu) || []).length;
        const inside = twins.filter((n) => a.contains(n)).length;
        if (short && inside > short.inside) { e.near = short.t; break; }
        if (letters >= 10) { e.near = t.slice(0, 70); break; }
        if (letters >= 2 && inside < twins.length && inside <= 6) short = { t, inside };
      }
    });
    const headings = [...document.querySelectorAll("h1, h2, h3")].map((h) => clean(h.innerText)).filter(Boolean).slice(0, 12);
    const looked = new Map();
    const shows = (node) => {
      let el = node;
      while (el?.parentElement && getComputedStyle(el).display === "contents") el = el.parentElement;
      if (!looked.has(el)) {
        let ok = el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
        if (ok) {
          const r = el.getBoundingClientRect();
          ok = r.width >= 1 && r.height >= 1 && r.right > 0 && r.left < document.documentElement.scrollWidth;
        }
        looked.set(el, ok);
      }
      return looked.get(el);
    };
    const CELL = "td, th, [role=cell], [role=gridcell], [role=columnheader], [role=rowheader]"; // i18n-ignore CSS selector
    const ROW = "tr, [role=row]"; // i18n-ignore CSS selector
    const reader = () => {
      let row = null;
      let cell = null;
      return (n, out) => {
        const r = n.parentElement.closest(ROW);
        const c = n.parentElement.closest(CELL);
        if (r && r === row && c !== cell) out.push("|");
        else if (r && row && r !== row) out.push("||");
        row = r;
        cell = c;
        out.push(n.nodeValue);
      };
    };
    const words = [];
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const read = reader();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeValue.trim() && n.parentElement && shows(n.parentElement)) read(n, words);
      }
    }
    const whole = clean(words.join(" "));
    let text = whole.slice(0, maxText);
    if (whole.length > maxText && document.body) {
      const seen = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const read = reader();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.nodeValue.trim()) continue;
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.width > 0 && r.bottom > 0 && r.top < innerHeight && n.parentElement && shows(n.parentElement)) read(n, seen);
      }
      const head = whole.slice(0, Math.floor(maxText / 5));
      const view = clean(seen.join(" "));
      if (view && !head.includes(view)) text = `${head} … ${view}`.slice(0, maxText);
    }
    return { url: location.href, title: document.title, text, headings, elements: out };
  };
  const data = await page.evaluate(`(() => { const iconOf = ${iconOf}; return (${look})(${JSON.stringify({ sel: OBSERVE_SELECTOR, maxElements, maxText })}); })()`); // i18n-ignore source sent to the page
  data.canScroll = await page.evaluate(scrollMain, { dry: true }).catch(() => false);
  return data;
}

export function locatorFor(page, el) {
  return page.locator(`[data-thulu-id="${el.id}"]`).first();
}

const ROLES = new Set(["button", "link", "checkbox", "radio", "textbox", "searchbox", "combobox", "tab", "menuitem", "option", "switch", "spinbutton", "slider"]);

export async function resolveLocator(page, el, obs) {
  const marked = locatorFor(page, el);
  if (await marked.count()) {
    if (["checkbox", "radio"].includes(el.role)) {
      const label = await marked.evaluate((i) => {
        for (const old of document.querySelectorAll("[data-thulu-label]")) old.removeAttribute("data-thulu-label");
        const l = (i.id && document.querySelector(`label[for="${CSS.escape(i.id)}"]`)) || i.closest("label");
        if (!l) return false;
        const r = i.getBoundingClientRect();
        const reached = r.width >= 2 && r.height >= 2 && i.checkVisibility({ opacityProperty: true })
          && i.getRootNode().elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === i;
        if (reached) return false;
        const lr = l.getBoundingClientRect();
        const mid = l.getRootNode().elementFromPoint?.(lr.left + lr.width / 2, lr.top + lr.height / 2);
        if (mid?.closest("a, button") && l.contains(mid.closest("a, button"))) return false;
        l.setAttribute("data-thulu-label", "");
        return true;
      }).catch(() => false);
      if (label) return { loc: page.locator("[data-thulu-label]"), via: "label" };
    }
    return { loc: marked, via: "data-thulu-id" };
  }
  if (ROLES.has(el.role) && el.name) {
    const twins = obs.elements.filter((e) => e.role === el.role && e.name === el.name);
    const nth = Math.max(0, twins.indexOf(el));
    const loc = page.getByRole(el.role, { name: el.name, exact: true });
    if ((await loc.count()) > nth) return { loc: loc.nth(nth), via: "role+name" };
  }
  if (el.name) {
    const loc = page.getByText(el.name, { exact: true });
    if (await loc.count()) return { loc: loc.first(), via: "text" };
  }
  return { loc: marked, via: "data-thulu-id (lost)" };
}
