import { locale, t } from "../../i18n";
import { api } from "../api";
import { roleWithin } from "../api-keys";
import { sessionInfo } from "../auth";
import { loadState } from "../load-state";
import { dirty } from "../reactive";
import { buttonHTML } from "../ui/button";
import { confirmDialog } from "../ui/confirm";
import { inputHTML, selectHTML } from "../ui/control";
import { disclosureHTML } from "../ui/disclosure";
import { esc } from "../ui/dom";
import { foldListHTML, foldSectionHTML } from "../ui/fold";
import {
  fieldHTML,
  formErrorHTML,
  inlineStatusHTML,
  setFieldError,
  setFormError,
  setInlineStatus,
} from "../ui/form";
import { stateHTML, type EngineState } from "./list";
import { notOffered } from "./not-offered";

export type JevImages = "off" | "doubt" | "always";

export interface JevSettings {
  configured: boolean;
  key_hint: string;
  base_url: string;
  daily_limit: number;
  images: JevImages;
  used_today: number;
  updated_by: string;
  updated_at: string | null;
}

export interface JevCheck {
  ok: boolean;
  status: number;
  ms?: number;
  message?: string;
}

export function jevBody(
  cur: JevSettings,
  form: { key: string; base_url: string; daily_limit: string; images: string },
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const key = form.key.trim();
  if (key) body.key = key;
  const base = form.base_url.trim();
  if (base && base !== cur.base_url) body.base_url = base;
  const limit = Number(form.daily_limit);
  if (form.daily_limit.trim() && Number.isFinite(limit) && limit !== cur.daily_limit)
    body.daily_limit = Math.trunc(limit);
  if (form.images && form.images !== cur.images) body.images = form.images;
  return body;
}

export function jevState(s: JevSettings): EngineState {
  if (!s.configured) return { text: t("settings.llm.state.none"), tone: "muted", dot: "empty" };
  if (s.used_today >= s.daily_limit)
    return { text: t("lib.jev_settings.limit_reached"), tone: "warn", dot: "warn" };
  return { text: t("settings.llm.state.ready"), tone: "neutral", dot: "ok" };
}

function keyFieldHTML(s: JevSettings, admin: boolean, replacing: boolean): string {
  if (s.configured && !replacing)
    return (
      `<div class="field"><span class="field-label">${esc(t("lib.jev_settings.key"))}</span>` +
      `<div class="eng-key"><span class="mono">${esc(s.key_hint)}</span>` +
      (admin
        ? buttonHTML({
            label: t("lib.jev_settings.replace"),
            size: "sm",
            attrs: { "data-jev": "replace" },
          })
        : "") +
      `</div></div>`
    );
  const input = inputHTML({
    type: "password",
    attrs: { id: "jev-key", autocomplete: "off", spellcheck: "false", disabled: !admin },
  });
  return fieldHTML({
    label: t("lib.jev_settings.key"),
    for: "jev-key",
    help: t("lib.jev_settings.key_help"),
    errorId: "jev-key-error",
    control: replacing
      ? `<div class="eng-key">${input}${buttonHTML({
          label: t("common.buttons.cancel"),
          size: "sm",
          variant: "ghost",
          attrs: { "data-jev": "keep" },
        })}</div>`
      : input,
  });
}

function jevActionsHTML(s: JevSettings): string {
  const act = (label: string, name: string) =>
    buttonHTML({ label, size: "sm", variant: "ghost", attrs: { "data-jev": name } });
  return (
    `<div class="form-actions">` +
    buttonHTML({
      label: t("common.buttons.save"),
      size: "sm",
      type: "submit",
      disabled: true,
      attrs: { "data-save": "" },
    }) +
    (s.configured
      ? act(t("lib.jev_settings.check"), "check") + act(t("lib.jev_settings.remove"), "remove")
      : "") +
    inlineStatusHTML({ id: "jev-status" }) +
    `</div>`
  );
}

export function jevRowHTML(s: JevSettings, admin: boolean): string {
  const n = (x: number) => x.toLocaleString(locale, { useGrouping: true });
  const state = jevState(s);
  const disabled = !admin;
  const form =
    `<form id="jev-form" class="form-stack eng-form" novalidate>` +
    keyFieldHTML(s, admin, false) +
    fieldHTML({
      label: t("lib.jev_settings.daily_limit"),
      for: "jev-limit",
      help: t("lib.jev_settings.daily_limit_help"),
      cls: "eng-short",
      control: inputHTML({
        type: "number",
        attrs: {
          id: "jev-limit",
          min: 1,
          step: 1,
          inputmode: "numeric",
          value: String(s.daily_limit),
          "aria-describedby": "jev-limit-help",
          disabled,
        },
      }),
    }) +
    fieldHTML({
      label: t("lib.jev_settings.images"),
      for: "jev-images",
      help: t("lib.jev_settings.images_help"),
      control: selectHTML({
        value: s.images,
        options: [
          { value: "off", label: t("lib.jev_settings.images_off") },
          { value: "doubt", label: t("lib.jev_settings.images_doubt") },
          { value: "always", label: t("lib.jev_settings.images_always") },
        ],
        attrs: { id: "jev-images", "aria-describedby": "jev-images-help", disabled },
      }),
    }) +
    disclosureHTML({
      variant: "fields",
      summary: t("settings.llm.labels.more"),
      bodyHTML: fieldHTML({
        label: t("lib.jev_settings.base_url"),
        for: "jev-base",
        control: inputHTML({ type: "url", attrs: { id: "jev-base", value: s.base_url, disabled } }),
      }),
    }) +
    formErrorHTML({ id: "jev-error" }) +
    (admin
      ? jevActionsHTML(s)
      : `<p class="field-help">${esc(t("settings.llm.engine.read_only"))}</p>`) +
    `</form>`;
  return foldListHTML([
    {
      key: "engine-tests:jev",
      title: t("lib.jev_settings.title"),
      meta: s.configured
        ? t("lib.jev_settings.used", { used: n(s.used_today), limit: n(s.daily_limit) })
        : t("lib.jev_settings.intro"),
      stateHTML: stateHTML(state),
      tone: state.tone,
      bodyHTML: foldSectionHTML({ bodyHTML: form }),
    },
  ]);
}

export function checkText(c: JevCheck): string {
  if (c.ok) return t("lib.jev_settings.check_ok", { ms: c.ms ?? 0 });
  return c.message ?? t("lib.jev_settings.check_failed", { status: c.status });
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function mountJevSettings(
  section: HTMLElement,
  host: HTMLElement,
  opts: { toast: (msg: string) => void },
): { refresh: () => Promise<void>; dirty: () => boolean } {
  let cur: JevSettings | null = null;
  let admin = false;
  let touched = false;

  const find = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel);
  const val = (id: string) => find<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value ?? "";

  const typed = () => ({
    key: val("jev-key"),
    base_url: val("jev-base"),
    daily_limit: val("jev-limit"),
    images: val("jev-images"),
  });
  const load = loadState(host, {
    title: t("settings.llm.errors.jev_failed"),
    retry: () => void read(),
  });

  function setTouched(on: boolean): void {
    touched = on;
    const save = find<HTMLButtonElement>("[data-save]");
    if (save) save.disabled = !on;
  }

  function paint(): void {
    section.hidden = !cur;
    if (!cur) return;
    const focused = host.contains(document.activeElement);
    touched = false;
    host.innerHTML = jevRowHTML(cur, admin);
    if (focused) find(".fold-toggle")?.focus();
  }

  function paintKey(replacing: boolean): void {
    const field = find('#jev-key, [data-jev="replace"]')?.closest(".field");
    if (!cur || !field) return;
    field.outerHTML = keyFieldHTML(cur, admin, replacing);
    if (!replacing) setTouched(Object.keys(jevBody(cur, typed())).length > 0);
    find(replacing ? "#jev-key" : '[data-jev="replace"]')?.focus();
  }

  const editing = () => touched || dirty.isFocusInEditable(host);

  async function read(): Promise<void> {
    let next: JevSettings | null = null;
    let role: string | undefined;
    try {
      const [s, me] = await Promise.all([api.get<JevSettings>("/settings/jev"), sessionInfo()]);
      next = s;
      role = me?.role;
    } catch (err) {
      if (!notOffered(err)) {
        section.hidden = false;
        load.failed(err);
        return;
      }
    }
    load.ok();
    if (editing()) return;
    cur = next;
    admin = roleWithin("admin", role);
    paint();
  }

  async function refresh(): Promise<void> {
    if (!editing()) await read();
  }

  host.addEventListener("input", (ev) => {
    setTouched(true);
    setFieldError(ev.target as HTMLElement, "");
  });

  host.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!cur) return;
    const error = find("#jev-error");
    if (error) setFormError(error, "");
    const key = find<HTMLInputElement>("#jev-key");
    if (!cur.configured && key && !key.value.trim()) {
      setFieldError(key, t("lib.jev_settings.key_required"), { focus: true });
      return;
    }
    const body = jevBody(cur, typed());
    if (!Object.keys(body).length) {
      paint();
      return;
    }
    const save = find<HTMLButtonElement>("[data-save]");
    if (save) save.disabled = true;
    api.put<JevSettings>("/settings/jev", body).then(
      (s) => {
        cur = s;
        paint();
        opts.toast(t("lib.jev_settings.saved"));
      },
      (e: unknown) => {
        if (save) save.disabled = false;
        if (error) setFormError(error, errText(e));
      },
    );
  });

  host.addEventListener("click", (ev) => {
    const act = (ev.target as HTMLElement).closest<HTMLElement>("[data-jev]")?.dataset.jev;
    if (act === "replace") paintKey(true);
    if (act === "keep") paintKey(false);
    if (act === "check") void check();
    if (act === "remove") void remove();
  });

  async function check(): Promise<void> {
    const out = find("#jev-status");
    if (!out) return;
    setInlineStatus(out, "neutral", t("lib.jev_settings.checking"));
    try {
      const c = await api.post<JevCheck>("/settings/jev/check", {});
      setInlineStatus(out, c.ok ? "ok" : "danger", checkText(c));
    } catch (e) {
      setInlineStatus(out, "danger", errText(e));
    }
  }

  async function remove(): Promise<void> {
    const ok = await confirmDialog({
      title: t("lib.jev_settings.remove_title"),
      message: t("lib.jev_settings.remove_body"),
      confirmLabel: t("lib.jev_settings.remove"),
      danger: true,
      action: () => api.del("/settings/jev"),
    });
    if (!ok) return;
    touched = false;
    opts.toast(t("lib.jev_settings.removed"));
    await refresh();
  }

  return { refresh, dirty: () => touched };
}
