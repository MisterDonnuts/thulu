// The save section: where the case goes (feature, production, collections) once the replay
// without the agent passed, and what it says after the save.

import { locale, t } from "../../i18n";
import { listOf } from "../format";
import { listFeatures, type Feature } from "../tests-api";
import { buttonHTML } from "../ui/button";
import { attrsHTML, esc } from "../ui/dom";
import { openPicker, type PickerItem } from "../ui/picker";
import { fmtClock } from "../time";
import type { Proposal, ProposedCollection, SaveBody, SavedRun } from "./api";

type Preset = NonNullable<ProposedCollection["schedule_preset"]>;

const DAY_KEYS: Record<Preset["days"], string> = {
  daily: "tests.new.save.days.daily",
  weekdays: "tests.new.save.days.weekdays",
  mondays: "tests.new.save.days.mondays",
};

// 20:00 to 06:59.
function nightTime(time: string): boolean {
  const h = Number(time.split(":")[0]);
  return Number.isFinite(h) && (h >= 20 || h < 7);
}

// A collection without an environment never runs (the seeded "Completa de noche" starts that way):
// no sentence may promise its runs.
function hasEnv(c: { environments: ProposedCollection["environments"] }): boolean {
  return (c.environments ?? []).length > 0;
}

// hint: the line under the collection's own name in the picker, which need not name it again.
function runPart(
  c: Pick<ProposedCollection, "trigger" | "name" | "schedule_preset">,
  hint = false,
): string {
  if (c.trigger === "deploy") return t("tests.new.save.deploy");
  if (c.trigger === "manual")
    return hint ? t("tests.new.save.manual_hint") : t("tests.new.save.manual", { name: c.name });
  const p = c.schedule_preset;
  if (!p) return t("tests.new.save.cron", { name: c.name });
  if (nightTime(p.time)) return t("tests.new.save.night");
  return t("tests.new.save.preset", { days: t(DAY_KEYS[p.days]), time: p.time });
}

// Schedules first, then deploys, then the manual ones: "corre de noche y después de cada deploy".
const TRIGGER_ORDER: Record<string, number> = { schedule: 0, deploy: 1, manual: 2 };
const triggerRank = (trigger: string): number => TRIGGER_ORDER[trigger] ?? 3;

// When the checked collections run the case: "corre de noche y después de cada deploy". Without
// production, deploy collections drop out of the sentence, and so do collections without an
// environment, which never run.
export function describeRuns(
  collections: ReadonlyArray<
    Pick<ProposedCollection, "trigger" | "name" | "schedule_preset" | "checked" | "environments">
  >,
  prod: boolean,
): string {
  const parts: string[] = [];
  const ordered = [...collections].sort((a, b) => triggerRank(a.trigger) - triggerRank(b.trigger));
  for (const c of ordered) {
    if (!c.checked || !hasEnv(c) || (c.trigger === "deploy" && !prod)) continue;
    const part = runPart(c);
    if (!parts.includes(part)) parts.push(part);
  }
  return parts.length ? listOf(parts) : t("tests.new.save.none");
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function nextRunText(iso: string, now: Date): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const time = fmtClock(iso);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const h = d.getHours();
  if ((sameDay(d, now) && h >= 20) || (sameDay(d, tomorrow) && h < 7)) {
    return t("tests.new.save.run_tonight", { time });
  }
  if (sameDay(d, now)) return t("tests.new.save.run_today", { time });
  if (sameDay(d, tomorrow)) return t("tests.new.save.run_tomorrow", { time });
  const day = d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });
  return t("tests.new.save.run_day", { day, time });
}

// After the save: "Corre esta noche a las 03:00 y en el próximo deploy." A run without an
// environment never happens, whatever its trigger.
export function runsDoneText(runs: readonly SavedRun[], now: Date = new Date()): string {
  const parts: string[] = [];
  for (const r of runs) {
    if (!hasEnv(r)) continue;
    let part = "";
    if (r.trigger === "deploy") part = t("tests.new.save.run_deploy");
    else if (r.trigger === "schedule" && r.next_run_at) part = nextRunText(r.next_run_at, now);
    if (part && !parts.includes(part)) parts.push(part);
  }
  return parts.length
    ? t("tests.new.save.runs", { when: listOf(parts) })
    : t("tests.new.save.runs_none");
}

// The warning under "también en producción" against an unsafe proposal.
export function unsafeText(reason: Proposal["safe_reason"] | undefined): string {
  const args = reason?.args ?? {};
  const s = (k: string) => (typeof args[k] === "string" ? args[k] : "");
  switch (reason?.code ?? "") {
    case "writes": {
      const more = typeof args.more === "number" ? args.more : 0;
      const method = s("method");
      const path = s("path");
      return more > 0
        ? t("tests.new.save.unsafe.writes_more", { method, path, count: more })
        : t("tests.new.save.unsafe.writes", { method, path });
    }
    case "side_effect_step":
      return t("tests.new.save.unsafe.side_effect_step", { label: s("label") });
    case "not_verified":
      return t("tests.new.save.unsafe.not_verified");
    default:
      return "";
  }
}

export interface SaveChoice {
  featureId: string;
  newFeature: string; // a name typed in the picker; wins over featureId
  featureName: string;
  prod: boolean;
  checked: Set<string>;
}

export function initialChoice(p: Proposal): SaveChoice {
  const f = p.feature;
  return {
    featureId: f?.id ?? "",
    newFeature: f && !f.id ? f.name : "",
    featureName: f?.name ?? "",
    prod: p.safe_for_prod,
    checked: new Set((p.collections ?? []).filter((c) => c.checked || c.locked).map((c) => c.id)),
  };
}

export function saveBody(p: Proposal, c: SaveChoice): SaveBody {
  const pick = (p.collections ?? [])
    .filter((x) => !x.locked && c.checked.has(x.id))
    .map((x) => x.id);
  return {
    feature_id: c.newFeature ? "" : c.featureId,
    new_feature_name: c.newFeature,
    safe_for_prod: c.prod,
    collection_ids: pick,
  };
}

function lnk(attr: string, label: string, title: string, extra = ""): string {
  return `<button${attrsHTML({ type: "button", class: "tnc-lnk", [attr]: "", title, "aria-label": `${label}. ${title}` })}>${esc(label)}</button>${extra}`;
}

export interface SaveSectionOptions {
  projectId: string;
  canSave: boolean; // a signed-in person with the developer role
  blockedReason: string;
  // True when the case is in the library: the owner then paints the done state over this element.
  onSave(body: SaveBody): Promise<boolean>;
  signal: AbortSignal;
}

// The section's markup and its pickers; render() repaints from the proposal and the choice.
export class SaveSection {
  private proposal: Proposal | null = null;
  private choice: SaveChoice | null = null;
  private features: Feature[] | null = null;
  private busy = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly o: SaveSectionOptions,
  ) {
    el.addEventListener("click", (e) => this.click(e), { signal: o.signal });
  }

  show(p: Proposal): void {
    const fresh = !this.proposal;
    this.proposal = p;
    if (fresh || !this.choice) this.choice = initialChoice(p);
    this.render();
  }

  private collections(): ProposedCollection[] {
    const p = this.proposal;
    const c = this.choice;
    if (!p || !c) return [];
    return (p.collections ?? []).map((x) => ({ ...x, checked: x.locked || c.checked.has(x.id) }));
  }

  render(): void {
    const p = this.proposal;
    const c = this.choice;
    if (!p || !c) return;
    const feature = c.newFeature || c.featureName || t("tests.new.save.no_feature");
    const others = listOf((p.other_envs ?? []).map((e) => e.label));
    const prodLabel = c.prod
      ? t("tests.new.save.prod_on")
      : t("tests.new.save.prod_off", { envs: others });
    const when = describeRuns(this.collections(), c.prod);
    const warn = c.prod && !p.safe_for_prod ? unsafeText(p.safe_reason) : "";
    const sum =
      `<p class="tnc-sum">` +
      lnk("data-save-feature", feature, t("tests.new.save.feature_title")) +
      ` · ${lnk("data-save-prod", prodLabel, t("tests.new.save.prod_title"))}` +
      ` · ${lnk("data-save-when", when, t("tests.new.save.when_title"))}</p>`;
    const warning = warn ? `<p class="tnc-warn" role="note">${esc(warn)}</p>` : "";
    const button = buttonHTML({
      label: this.busy ? t("tests.new.save.saving") : t("tests.new.save.save"),
      variant: "primary",
      disabled: this.busy || !this.o.canSave,
      title: this.o.canSave ? undefined : this.o.blockedReason,
      cls: "tnc-save-go",
      attrs: { "data-save-go": "" },
    });
    const why = this.o.canSave ? "" : `<p class="tnc-note">${esc(this.o.blockedReason)}</p>`;
    this.el.innerHTML = `${sum}${warning}${button}${why}`;
  }

  private click(e: Event): void {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLElement>(
      "[data-save-feature],[data-save-prod],[data-save-when],[data-save-go]",
    );
    const c = this.choice;
    if (!btn || !c) return;
    if (btn.hasAttribute("data-save-prod")) this.toggleProd(c);
    else if (btn.hasAttribute("data-save-feature")) void this.pickFeature(btn, c);
    else if (btn.hasAttribute("data-save-when")) this.pickCollections(btn, c);
    else void this.save();
  }

  // Production on or off; deploy collections that are not locked follow it.
  private toggleProd(c: SaveChoice): void {
    c.prod = !c.prod;
    for (const x of this.proposal?.collections ?? []) {
      if (x.locked || x.trigger !== "deploy" || x.mode !== "pick") continue;
      if (c.prod) c.checked.add(x.id);
      else c.checked.delete(x.id);
    }
    this.render();
  }

  private async pickFeature(anchor: HTMLElement, c: SaveChoice): Promise<void> {
    if (!this.features) {
      try {
        this.features = (await listFeatures(this.o.projectId)).features;
      } catch {
        this.features = [];
      }
    }
    if (this.o.signal.aborted) return;
    const items: PickerItem[] = [
      { value: "", label: t("tests.new.save.no_feature"), selected: !c.featureId && !c.newFeature },
      ...this.features
        .filter((f) => f.status === "active")
        .map((f) => ({
          value: f.id,
          label: f.name,
          selected: !c.newFeature && f.id === c.featureId,
        })),
    ];
    openPicker(anchor, {
      label: t("tests.new.save.feature_picker"),
      search: t("tests.new.save.feature_search"),
      // Wide enough for the search's placeholder: the anchor is one short feature name.
      width: "md",
      items,
      onSelect: (item) => {
        c.featureId = item.value;
        c.newFeature = "";
        c.featureName = item.value ? item.label : "";
        this.render();
      },
      createLabel: (q) => (q.trim() ? t("tests.new.save.new_feature", { name: q.trim() }) : null),
      onCreate: (q) => {
        const name = q.trim();
        const same = this.features?.find((f) => f.name.toLowerCase() === name.toLowerCase());
        c.featureId = same?.id ?? "";
        c.newFeature = same ? "" : name;
        c.featureName = same?.name ?? name;
        this.render();
      },
    });
  }

  private pickCollections(anchor: HTMLElement, c: SaveChoice): void {
    const all = this.proposal?.collections ?? [];
    const locked = all.some((x) => x.locked);
    openPicker(anchor, {
      label: t("tests.new.save.collections"),
      multi: true,
      width: "md",
      hint: locked ? t("tests.new.save.locked_hint") : undefined,
      items: () =>
        all.map((x) => ({
          value: x.id,
          label: x.name,
          hint: hasEnv(x) ? runPart(x, true) : t("tests.new.save.no_env"),
          selected: x.locked || c.checked.has(x.id),
          disabled: x.locked,
        })),
      onSelect: (item) => {
        if (c.checked.has(item.value)) c.checked.delete(item.value);
        else c.checked.add(item.value);
        this.render();
      },
    });
  }

  private async save(): Promise<void> {
    if (this.busy || !this.proposal || !this.choice || !this.o.canSave) return;
    this.busy = true;
    this.render();
    let saved = false;
    try {
      saved = await this.o.onSave(saveBody(this.proposal, this.choice));
    } finally {
      this.busy = false;
      // A saved case leaves the done state the owner painted here; only a failure shows the form again.
      if (!saved && !this.o.signal.aborted) this.render();
    }
  }
}

// runs is null when the page reopens a case saved before: the runs are not known any more. A case
// archived since is not in the library any more: the line says so and the link opens its page.
export function savedHTML(
  key: string,
  runs: readonly SavedRun[] | null,
  viewHref: string,
  archived = false,
): string {
  const title = archived
    ? t("tests.new.save.done_archived", { key })
    : t("tests.new.save.done", { key });
  return (
    `<div class="tnc-done">` +
    `<p class="tnc-done-title">${esc(title)}</p>` +
    (runs && !archived ? `<p class="tnc-note">${esc(runsDoneText(runs))}</p>` : "") +
    `<div class="tnc-done-actions">` +
    buttonHTML({
      label: archived ? t("tests.new.save.view_case") : t("tests.new.save.view"),
      href: viewHref,
    }) +
    buttonHTML({ label: t("tests.new.save.again"), attrs: { "data-save-again": "" } }) +
    `</div></div>`
  );
}
