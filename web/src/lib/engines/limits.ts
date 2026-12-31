import { locale, t } from "../../i18n";
import { api, ApiError } from "../api";
import { roleWithin } from "../api-keys";
import { sessionInfo } from "../auth";
import { loadState } from "../load-state";
import {
  EXTRA_HOUR_USD,
  MAX_EXTRA_CAP_USD,
  extraCapEditable,
  parseExtraCap,
  usd,
  type Entitlements,
} from "../plan";
import { dirty } from "../reactive";
import { buttonHTML } from "../ui/button";
import { inputHTML } from "../ui/control";
import { esc } from "../ui/dom";
import { foldListHTML, type FoldOptions, foldSectionHTML } from "../ui/fold";
import { fieldHTML, setFieldError } from "../ui/form";
import type { makeToast } from "../ui/toast";
import { notOffered } from "./not-offered";

export interface WorkspaceLimit {
  value: number | null;
  default: number;
  ceiling: number;
  effective: number;
}

export type WorkspaceSettings = Partial<Record<string, WorkspaceLimit>>;

const RUN = "agent.max_run_minutes";
const TURNS = "agent_turns_per_thread";

export function durationText(minutes: number): string {
  if (!(minutes > 0)) return t("settings.run_limit.no_limit");
  const h = Math.floor(minutes / 60);
  const min = minutes % 60;
  if (!h) return t("settings.run_limit.minutes", { min });
  return min
    ? t("settings.run_limit.hours_minutes", { h, min })
    : t("settings.run_limit.hours", { h });
}

export function parseWhole(raw: string, max: number, error: string): number | { error: string } {
  const s = raw.trim();
  const n = Number(s);
  return s === "" || !Number.isInteger(n) || n < 1 || n > max ? { error } : n;
}

export interface LimitRow {
  id: "run" | "turns" | "extra";
  title: string;
  now: string;
  label: string;
  help: string;
  saved: string;
  placeholder?: string;
  min: number;
  max: number;
  reset?: string;
  parse: (raw: string) => number | { error: string };
  put: (value: number | null) => Promise<string>;
}

type Settle = (view: WorkspaceSettings) => void;

const putLimit = (key: string, value: number | null) =>
  api.put<WorkspaceSettings>(`/workspace-settings/${key}`, value);

export function runLimitRow(l: WorkspaceLimit, settle: Settle): LimitRow {
  const max = l.ceiling.toLocaleString(locale, { useGrouping: true });
  const now =
    l.value === null
      ? t("settings.run_limit.now_default", { limit: durationText(l.default) })
      : l.value > l.ceiling
        ? t("settings.run_limit.now_capped", {
            value: durationText(l.value),
            limit: durationText(l.effective),
          })
        : t("settings.run_limit.now_own", { limit: durationText(l.value) });
  return {
    id: "run",
    title: t("settings.run_limit.title"),
    now,
    label: t("settings.run_limit.label"),
    help: t("settings.run_limit.help", { max, limit: durationText(l.ceiling) }),
    saved: l.value === null ? "" : String(l.value),
    placeholder: l.default > 0 ? String(l.default) : undefined,
    min: 1,
    max: l.ceiling,
    reset: l.value === null ? undefined : t("settings.run_limit.use_default"),
    parse: (raw) => parseWhole(raw, l.ceiling, t("settings.run_limit.out_of_range", { max })),
    put: async (value) => {
      settle(await putLimit(RUN, value));
      return value === null
        ? t("settings.run_limit.cleared", { limit: durationText(l.default) })
        : t("settings.run_limit.saved", { limit: durationText(value) });
    },
  };
}

export function turnsLimitRow(l: WorkspaceLimit, settle: Settle): LimitRow {
  const max = l.ceiling;
  return {
    id: "turns",
    title: t("settings.turns_limit.title"),
    now:
      l.value === null
        ? t("settings.turns_limit.now_default", { count: l.default })
        : t("settings.turns_limit.now_own", { count: l.effective }),
    label: t("settings.turns_limit.label"),
    help: t("settings.turns_limit.help", { max }),
    saved: l.value === null ? "" : String(l.value),
    placeholder: String(l.default),
    min: 1,
    max,
    reset:
      l.value === null ? undefined : t("settings.turns_limit.use_default", { count: l.default }),
    parse: (raw) => parseWhole(raw, max, t("settings.turns_limit.out_of_range", { max })),
    put: async (value) => {
      settle(await putLimit(TURNS, value));
      return value === null
        ? t("settings.turns_limit.cleared", { count: l.default })
        : t("settings.turns_limit.saved", { count: value });
    },
  };
}

export function extraCapRow(e: Entitlements, settle: (e: Entitlements) => void): LimitRow {
  const cap = e.hours?.cap_usd ?? e.extra_hours_cap_usd ?? 0;
  return {
    id: "extra",
    title: t("settings.extra_hours.title"),
    now:
      cap > 0
        ? t("settings.extra_hours.now", { cap: usd(cap) })
        : t("settings.extra_hours.now_off"),
    label: t("settings.extra_hours.label"),
    help: t("settings.extra_hours.help", { price: usd(EXTRA_HOUR_USD) }),
    saved: String(cap),
    min: 0,
    max: MAX_EXTRA_CAP_USD,
    parse: (raw) => {
      const parsed = parseExtraCap(raw);
      return "error" in parsed ? parsed : parsed.usd;
    },
    put: async (value) => {
      settle(await api.put<Entitlements>("/entitlements/extra-hours-cap", { cap_usd: value ?? 0 }));
      return t("settings.extra_hours.saved");
    },
  };
}

export function limitFold(row: LimitRow, admin: boolean): FoldOptions {
  const id = `limit-${row.id}`;
  const actions = admin
    ? `<div class="form-actions">` +
      buttonHTML({
        label: t("common.buttons.save"),
        size: "sm",
        type: "submit",
        disabled: true,
        attrs: { "data-save": "" },
      }) +
      (row.reset
        ? buttonHTML({
            label: row.reset,
            size: "sm",
            variant: "ghost",
            attrs: { "data-reset": row.id },
          })
        : "") +
      `</div>`
    : `<p class="field-help">${esc(t("settings.llm.engine.read_only"))}</p>`;
  return {
    key: `limits:${row.id}`,
    title: row.title,
    meta: row.now,
    bodyHTML: foldSectionHTML({
      bodyHTML:
        `<form class="form-stack eng-form" data-limit="${row.id}" novalidate>` +
        fieldHTML({
          label: row.label,
          for: id,
          help: row.help,
          errorId: `${id}-error`,
          cls: "eng-short",
          control: inputHTML({
            type: "number",
            attrs: {
              id,
              min: row.min,
              max: row.max,
              step: 1,
              inputmode: "numeric",
              value: row.saved,
              placeholder: row.placeholder,
              "aria-describedby": `${id}-help`,
              disabled: !admin,
            },
          }),
        }) +
        `${actions}</form>`,
    }),
  };
}

export function mountLimits(
  section: HTMLElement,
  host: HTMLElement,
  opts: { toast: ReturnType<typeof makeToast> },
): { refresh: () => Promise<void>; dirty: () => boolean } {
  let settings: WorkspaceSettings = {};
  let plan: Entitlements | null = null;
  let admin = false;
  const load = loadState(host, {
    title: t("settings.llm.errors.limits_failed"),
    retry: () => void refresh(),
  });

  function rows(): LimitRow[] {
    const settle = (view: WorkspaceSettings) => {
      settings = { ...settings, ...view };
    };
    const run = settings[RUN];
    const turns = settings[TURNS];
    return [
      ...(run ? [runLimitRow(run, settle)] : []),
      ...(turns ? [turnsLimitRow(turns, settle)] : []),
      ...(plan && extraCapEditable(plan)
        ? [
            extraCapRow(plan, (next) => {
              plan = next;
            }),
          ]
        : []),
    ];
  }

  function paint(settled?: LimitRow["id"]): void {
    const typed = new Map<string, string>();
    for (const row of rows()) {
      const input = host.querySelector<HTMLInputElement>(`#limit-${row.id}`);
      if (input && row.id !== settled && input.value !== input.defaultValue)
        typed.set(input.id, input.value);
    }
    const list = rows();
    section.hidden = !list.length;
    host.innerHTML = foldListHTML(list.map((row) => limitFold(row, admin)));
    for (const [id, value] of typed) {
      const input = host.querySelector<HTMLInputElement>(`#${id}`);
      if (!input) continue;
      input.value = value;
      paintSave(input);
    }
    if (settled)
      host.querySelector<HTMLElement>(`[data-fold="limits:${settled}"] .fold-toggle`)?.focus();
  }

  function paintSave(input: HTMLInputElement): void {
    const save = input.form?.querySelector<HTMLButtonElement>("[data-save]");
    if (save) save.disabled = !input.value.trim() || input.value === input.defaultValue;
  }

  async function refresh(): Promise<void> {
    if (dirty.isFocusInEditable(host)) return;
    const failures: unknown[] = [];
    const read = <T>(path: string, last: T, none: T) =>
      api.get<T>(path).catch((err: unknown) => {
        if (notOffered(err)) return none;
        failures.push(err);
        return last;
      });
    const [view, ent, me] = await Promise.all([
      read<WorkspaceSettings>("/workspace-settings", settings, {}),
      read<Entitlements | null>("/entitlements", plan, null),
      sessionInfo(),
    ]);
    settings = view;
    plan = ent;
    admin = roleWithin("admin", me?.role);
    const failed = failures.length > 0;
    if (!dirty.isFocusInEditable(host) && (rows().length || !failed)) paint();
    if (!failed) {
      load.ok();
      return;
    }
    section.hidden = false;
    load.failed(failures[0]);
  }

  async function put(row: LimitRow, input: HTMLInputElement, value: number | null) {
    const buttons = input.form?.querySelectorAll("button") ?? [];
    buttons.forEach((b) => (b.disabled = true));
    try {
      const done = await row.put(value);
      paint(row.id);
      opts.toast(done, "ok");
    } catch (err) {
      setFieldError(
        input,
        err instanceof ApiError && err.message ? err.message : t("settings.run_limit.save_failed"),
      );
      buttons.forEach((b) => (b.disabled = false));
      paintSave(input);
    }
  }

  const rowOf = (id: string | undefined) => rows().find((r) => r.id === id);

  host.addEventListener("input", (ev) => {
    const input = ev.target as HTMLInputElement;
    setFieldError(input, "");
    paintSave(input);
  });
  host.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const row = rowOf(form.dataset.limit);
    const input = form.querySelector("input");
    if (!row || !input || !admin) return;
    const value = row.parse(input.value);
    if (typeof value === "number") void put(row, input, value);
    else setFieldError(input, value.error, { focus: true });
  });
  host.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>("[data-reset]");
    const row = rowOf(btn?.dataset.reset);
    const input = btn?.closest("form")?.querySelector("input");
    if (row && input) void put(row, input, null);
  });

  return {
    refresh,
    dirty: () => Array.from(host.querySelectorAll("input")).some((i) => i.value !== i.defaultValue),
  };
}
