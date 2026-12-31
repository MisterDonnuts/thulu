import { t } from "../i18n";
import { api, ApiError } from "./api";
import { roleWithin } from "./api-keys";
import { sessionInfo } from "./auth";
import { withSaved } from "./keep-unseen";
import { pct, usd, type LearningSettings, type Stats } from "./learning";
import type { LLMProfile } from "./llm-profiles";
import { loadState } from "./load-state";
import { buttonHTML } from "./ui/button";
import { checkHTML } from "./ui/check";
import { inputHTML, selectHTML } from "./ui/control";
import { esc } from "./ui/dom";
import { factsHTML } from "./ui/facts";
import { fieldHTML, formErrorHTML, setFormError } from "./ui/form";
import { panelHTML } from "./ui/panel";

interface CuratorRoute {
  via: "agent" | "profile" | "none";
  name?: string;
  model?: string;
}

interface SettingsView {
  settings: LearningSettings;
  month_cost_usd: number;
  auto_apply_ready: boolean;
  curator?: CuratorRoute;
}

export function curatorText(c: CuratorRoute | undefined): string {
  if (c?.via === "agent") return t("lib.learning_settings.curator_agent", { name: c.name ?? "" });
  if (c?.via === "profile")
    return t("lib.learning_settings.curator_profile", { name: c.name ?? "", model: c.model ?? "" });
  return t("lib.learning_settings.curator_none");
}

export type LearningForm = Record<
  | "enabled"
  | "marks_enabled"
  | "auto_apply"
  | "trigger_score"
  | "monthly_budget_usd"
  | "max_marks_per_run"
  | "curator_profile"
  | "curator_model",
  string | boolean
>;

export function learningBody(cur: LearningSettings, f: LearningForm): Partial<LearningSettings> {
  const out: Partial<LearningSettings> = {};
  const flags = ["enabled", "marks_enabled", "auto_apply"] as const;
  for (const k of flags) if (f[k] !== cur[k]) out[k] = Boolean(f[k]);
  const nums = ["trigger_score", "monthly_budget_usd", "max_marks_per_run"] as const;
  for (const k of nums) {
    const raw = String(f[k]).trim();
    const n = Number(raw);
    if (raw && Number.isFinite(n) && n !== cur[k])
      out[k] = k === "monthly_budget_usd" ? n : Math.trunc(n);
  }
  const texts = ["curator_profile", "curator_model"] as const;
  for (const k of texts) {
    const v = String(f[k]).trim();
    if (v !== cur[k]) out[k] = v;
  }
  return out;
}

function profileSelectHTML(
  profiles: LLMProfile[],
  saved: string,
  value: string,
  admin: boolean,
): string {
  return selectHTML({
    options: [
      { value: "", label: t("lib.learning_settings.profile_default") },
      ...withSaved(
        profiles.map((p) => ({ value: p.id, label: p.name })),
        saved,
      ),
    ],
    value,
    attrs: { id: "lrn-profile", disabled: !admin },
  });
}

export function learningCardHTML(
  v: SettingsView,
  stats: Stats | null,
  profiles: LLMProfile[],
  admin: boolean,
): string {
  const s = v.settings;
  const ro = admin ? {} : { disabled: true };
  const num = (id: string, value: number, min: number, max: number, step = 1) =>
    inputHTML({
      type: "number",
      attrs: { id, min, max, step, inputmode: "decimal", value: String(value), ...ro },
    });
  const facts = factsHTML([
    { label: t("lib.learning_settings.curator"), value: curatorText(v.curator) },
    {
      label: t("lib.learning_settings.month_cost"),
      value: t("lib.learning_settings.of_budget", {
        cost: usd(v.month_cost_usd),
        budget: usd(s.monthly_budget_usd),
      }),
    },
    {
      label: t("lib.learning_settings.acceptance"),
      value: stats?.decided
        ? t("lib.learning_settings.acceptance_value", {
            pct: pct(stats.acceptance),
            count: stats.decided,
          })
        : t("lib.learning_settings.acceptance_none"),
    },
  ]);
  const form =
    `<form class="form-stack lrn-form" novalidate>` +
    checkHTML({
      id: "lrn-enabled",
      label: t("lib.learning_settings.enabled"),
      hint: t("lib.learning_settings.enabled_help"),
      checked: s.enabled,
      disabled: !admin,
    }) +
    checkHTML({
      id: "lrn-marks",
      label: t("lib.learning_settings.marks"),
      hint: t("lib.learning_settings.marks_help"),
      checked: s.marks_enabled,
      disabled: !admin,
    }) +
    `<div class="lrn-three">` +
    fieldHTML({
      label: t("lib.learning_settings.trigger"),
      for: "lrn-trigger",
      help: t("lib.learning_settings.trigger_help"),
      control: num("lrn-trigger", s.trigger_score, 1, 50),
    }) +
    fieldHTML({
      label: t("lib.learning_settings.budget"),
      for: "lrn-budget",
      help: t("lib.learning_settings.budget_help"),
      control: num("lrn-budget", s.monthly_budget_usd, 0, 1000, 0.5),
    }) +
    fieldHTML({
      label: t("lib.learning_settings.max_marks"),
      for: "lrn-max-marks",
      help: t("lib.learning_settings.max_marks_help"),
      control: num("lrn-max-marks", s.max_marks_per_run, 0, 10),
    }) +
    `</div><div class="lrn-two">` +
    fieldHTML({
      label: t("lib.learning_settings.profile"),
      for: "lrn-profile",
      help: t("lib.learning_settings.profile_help"),
      control: profileSelectHTML(profiles, s.curator_profile, s.curator_profile, admin),
    }) +
    fieldHTML({
      label: t("lib.learning_settings.model"),
      for: "lrn-model",
      help: t("lib.learning_settings.model_help"),
      control: inputHTML({
        mono: true,
        attrs: {
          id: "lrn-model",
          spellcheck: "false",
          autocomplete: "off",
          value: s.curator_model,
          ...ro,
        },
      }),
    }) +
    `</div>` +
    checkHTML({
      id: "lrn-auto",
      label: t("lib.learning_settings.auto_apply"),
      hint: v.auto_apply_ready
        ? t("lib.learning_settings.auto_apply_help")
        : t("lib.learning_settings.auto_apply_locked"),
      checked: s.auto_apply,
      disabled: !admin || (!v.auto_apply_ready && !s.auto_apply),
    }) +
    formErrorHTML({ id: "lrn-error" }) +
    (admin
      ? `<div class="form-actions">` +
        `<a class="btn btn-sm btn-ghost" href="/learning/">${esc(t("lib.learning_settings.open"))}</a>` +
        buttonHTML({
          label: t("common.buttons.save"),
          size: "sm",
          variant: "primary",
          type: "submit",
        }) +
        `</div>`
      : `<p class="muted">${esc(t("lib.learning_settings.read_only"))}</p>`) +
    `</form>`;
  return panelHTML({
    icon: "skills",
    title: t("lib.learning_settings.title"),
    bodyHTML: `<p class="panel-lede">${esc(t("lib.learning_settings.intro"))}</p>` + facts + form,
    attrs: { "data-learning-card": "" },
  });
}

export function mountLearningSettings(
  host: HTMLElement,
  opts: { toast: (msg: string) => void },
): { refresh: () => Promise<void> } {
  let view: SettingsView | null = null;
  let stats: Stats | null = null;
  let profiles: LLMProfile[] = [];
  let profilesError: unknown = null;
  let admin = false;

  const state = loadState(host, {
    title: t("lib.learning_settings.load_failed"),
    retry: () => void refresh(),
  });

  function paint(): void {
    if (!view) return;
    host.innerHTML = learningCardHTML(view, stats, profiles, admin);
    const row = host.querySelector<HTMLElement>(".lrn-two");
    if (!row) return;
    const state = loadState(row, {
      title: () => t("lib.learning_settings.profiles_failed"),
      retry: () => void readProfiles().then(show),
    });
    const show = () => {
      const sel = row.querySelector<HTMLSelectElement>("#lrn-profile");
      if (profilesError !== null) return state.failed(profilesError);
      state.ok();
      if (sel && view)
        sel.outerHTML = profileSelectHTML(
          profiles,
          view.settings.curator_profile,
          sel.value,
          admin,
        );
    };
    if (profilesError !== null) state.failed(profilesError);
  }

  async function readProfiles(): Promise<void> {
    if (!admin) return;
    try {
      profiles = (await api.get<{ profiles: LLMProfile[] | null }>("/llm-profiles")).profiles ?? [];
      profilesError = null;
    } catch (e) {
      profilesError = e instanceof ApiError && e.status === 503 ? null : e;
    }
  }

  async function refresh(): Promise<void> {
    try {
      const me = await sessionInfo();
      admin = roleWithin("admin", me?.role);
      const [v, st] = await Promise.all([
        api.get<SettingsView>("/learning/settings"),
        api.get<Stats>("/learning/stats").catch(() => null),
        readProfiles(),
      ]);
      state.ok();
      view = v;
      stats = st;
      paint();
    } catch (e) {
      state.failed(e);
    }
  }

  host.addEventListener("submit", (ev) => {
    const form = (ev.target as HTMLElement).closest<HTMLFormElement>("form.lrn-form");
    if (!form || !view) return;
    ev.preventDefault();
    const err = host.querySelector<HTMLElement>("#lrn-error");
    const val = (id: string) =>
      host.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value ?? "";
    const on = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`)?.checked ?? false;
    const body = learningBody(view.settings, {
      enabled: on("lrn-enabled"),
      marks_enabled: on("lrn-marks"),
      auto_apply: on("lrn-auto"),
      trigger_score: val("lrn-trigger"),
      monthly_budget_usd: val("lrn-budget"),
      max_marks_per_run: val("lrn-max-marks"),
      curator_profile: val("lrn-profile"),
      curator_model: val("lrn-model"),
    });
    if (err) setFormError(err, "");
    if (!Object.keys(body).length) return;
    form.setAttribute("aria-busy", "true");
    api.put("/learning/settings", body).then(
      async () => {
        await refresh();
        opts.toast(t("lib.learning_settings.saved"));
      },
      (e: unknown) => {
        form.removeAttribute("aria-busy");
        if (err) setFormError(err, e instanceof Error ? e.message : String(e));
      },
    );
  });

  return { refresh };
}
