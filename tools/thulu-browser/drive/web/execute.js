import { t } from "../../i18n.js";
import { stableSelector } from "../../evidence/selector.js";
import { scrollMain } from "../../lib/dom.js";
import { dialogPlan, recovering } from "../core/answers.js";
import { describe } from "../core/elements.js";
import { goalWords, namedKey, namesIn } from "../core/names.js";
import { fieldValue, sameValue } from "./feedback.js";
import { resolveLocator } from "./observe.js";

async function selectorOf(page, loc) {
  try {
    const h = await loc.elementHandle({ timeout: 2000 });
    return h ? await stableSelector(page, h) : null;
  } catch {
    return null;
  }
}

export async function notKept(page, fills) {
  const out = [];
  for (const f of fills) {
    if (f.secret || f.option !== undefined || !f.target) continue;
    const now = await fieldValue(page, f.target);
    if (now !== null && !sameValue(now, f.value)) out.push({ el: f.el, typed: f.value, shows: now });
  }
  return out;
}

function fieldName(el) {
  return el.name || el.placeholder || el.role;
}

function clickLabel(el, said) {
  if (el.name || el.placeholder) return t("text.drive_label_click", { name: fieldName(el) });
  if (said) return said[0].toUpperCase() + said.slice(1);
  return t("text.drive_label_click", { name: el.icon || el.role });
}

export async function execute(page, action, { A, obs, fresh, first, toFill, lastFill, steps, goal, part, action_text: said = part, actions, trialMs = 2500 }) {
  const dialog = dialogPlan(said) ?? dialogPlan(part);
  switch (action) {
    case "click": {
      const el = obs.elements.find((e) => e.id === A.click_target?.choice);
      if (!el) throw new Error(t("text.drive_no_target"));
      const { loc } = await (fresh ? resolveLocator(page, fresh.el, fresh.obs) : resolveLocator(page, el, obs));
      const target = await selectorOf(page, loc);
      if (!target) throw new Error(t("text.drive_no_selector", { what: describe(el) }));
      await loc.click({ trial: true, timeout: trialMs }).catch((err) => {
        throw new Error(t("text.drive_not_clickable", { what: describe(el), why: String(err?.message ?? err).split("\n")[0] }));
      });
      const recovers = recovering(steps.at(-1)) && !namesIn(goalWords(goal), el);
      await actions.click(target, clickLabel(el, first ? said : "").slice(0, 160),
        recovers || dialog ? { ...(recovers ? { recovers } : {}), ...(dialog ? { dialog } : {}) } : undefined);
      return { kind: "click", ok: true, sig: target, el: el.id, summary: `clicked ${el.id} ${describe(el)}` };
    }
    case "fill": {
      const fills = [];
      for (const f of toFill) {
        const { loc } = await resolveLocator(page, f.el, obs);
        const target = await selectorOf(page, loc);
        if (!target) throw new Error(t("text.drive_no_selector", { what: describe(f.el) }));
        if (f.type === "fill") {
          const label = t("text.drive_label_fill", { name: fieldName(f.el) }).slice(0, 160);
          await actions.fill(target, f.v.secret ? { secret: f.key } : { text: f.v.value }, label);
          fills.push({ key: f.key, el: f.el.id, target, secret: f.v.secret, value: f.v.secret ? undefined : f.v.value });
        } else {
          await actions.select(target, f.opt, t("text.drive_label_select", { option: f.opt }).slice(0, 160));
          fills.push({ el: f.el.id, what: describe(f.el).slice(0, 60), target, option: f.opt });
        }
      }
      const summary = "filled " + fills.map((f) => (f.key ? `"${f.key}" into ${f.el}` : `${f.el} ${f.what} = "${f.option}"`)).join(", "); // i18n-ignore text the executor reads
      return { kind: "fill", ok: true, fills, sig: fills.map((f) => f.target), summary };
    }
    case "press_enter":
      await actions.press("Enter", t("text.drive_label_enter"), lastFill?.target, dialog ? { dialog } : undefined); // i18n-ignore Playwright key name
      return { kind: "press_enter", ok: true, sig: lastFill?.target ?? "enter", summary: "pressed Enter" }; // i18n-ignore text the executor reads
    case "press_key": {
      const key = namedKey(said);
      if (!key) throw new Error(t("text.drive_no_target"));
      const fields = obs.elements.filter((e) => e.kind === "fill");
      let target = lastFill?.target;
      if (!target && fields.length === 1) target = await selectorOf(page, (await resolveLocator(page, fields[0], obs)).loc);
      await actions.press(key, t("text.drive_label_key", { key }).slice(0, 160), target ?? undefined, dialog ? { dialog } : undefined);
      return { kind: "press_key", ok: true, sig: `${target ?? "page"}:${key}`, summary: `pressed ${key}${target ? ` in ${target.slice(0, 60)}` : ""}` }; // i18n-ignore text the executor reads
    }
    case "scroll": {
      const more = await page.evaluate(scrollMain, { dry: true }).catch(() => false);
      await actions.scroll(t("text.drive_label_scroll"));
      return { kind: "scroll", ok: true, moved: more, summary: "scrolled down" }; // i18n-ignore text the executor reads
    }
    case "back": {
      const here = page.url();
      const prev = [...steps].reverse().find((s) => s.url !== here)?.url;
      if (!prev) throw new Error(t("text.drive_no_back"));
      await actions.navigate(prev, t("text.drive_label_back"));
      return { kind: "back", ok: true, sig: prev,
        summary: `went back by opening ${prev} again (the page reloaded: filters, sorting and typed values on it are reset)` }; // i18n-ignore text the executor reads
    }
    default:
      throw new Error(t("text.drive_no_executor", { action }));
  }
}
