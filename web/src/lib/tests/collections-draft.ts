// A collection being edited in Colecciones. Nothing here touches the DOM or the API: the tab keeps a
// Draft per card, asks what changed to write the foot ("Cambiaste 2 cosas…"), builds the PATCH
// from it and, after a 409, lays the person's edits over the copy someone else saved.

import { locale, t } from "../../i18n";
import { listOf } from "../format";
import type {
  Collection,
  CollectionInput,
  CollectionMode,
  CollectionPatch,
  CollectionTrigger,
  EnvRef,
  OnFail,
  PresetDays,
} from "../tests-api";
import { cronDays, envList } from "./format";

export interface Fields {
  name: string;
  mode: CollectionMode;
  trigger: CollectionTrigger;
  days: PresetDays;
  time: string;
  // The raw cron of a schedule that is not a preset, kept until the person picks a preset.
  cron: string;
  envIds: string[];
  onFail: OnFail;
  caseIds: string[];
}

export interface Draft {
  base: Collection;
  cur: Fields;
  isNew: boolean;
}

export type ChangeField =
  "name" | "trigger" | "where" | "on_fail" | "schedule" | "days" | "time" | "mode" | "members";

export interface Change {
  field: ChangeField;
  // Labels as the sentence writes them; empty for members.
  before: string;
  after: string;
  added?: string[];
  removed?: string[];
  // Mode changes: how many cases ran before and will run after.
  from?: number;
  to?: number;
}

// What changes() needs from the tab: the envs a collection may target, the key of a case id and
// how many cases a mode/member list runs.
export interface Lexicon {
  envs: EnvRef[];
  keyOf(id: string): string;
  count(mode: CollectionMode, caseIds: string[]): number;
}

export const DEFAULT_TIME = "03:00";
export const TIME_PRESETS = ["03:00", "06:00", "12:00", "22:00"] as const;
export const TRIGGERS: CollectionTrigger[] = ["deploy", "schedule", "manual"];
export const DAYS: PresetDays[] = ["daily", "weekdays", "mondays"];
export const FAILS: OnFail[] = ["task", "warn"];
export const MODES: CollectionMode[] = ["pick", "all"];

export const TRIGGER_LABEL: Record<CollectionTrigger, () => string> = {
  deploy: () => t("tests.collections.when.deploy"),
  schedule: () => t("tests.collections.when.schedule"),
  manual: () => t("tests.collections.when.manual"),
};
export const DAYS_LABEL: Record<PresetDays, () => string> = {
  daily: () => t("tests.collections.days.daily"),
  weekdays: () => t("tests.collections.days.weekdays"),
  mondays: () => t("tests.collections.days.mondays"),
};
export const FAIL_LABEL: Record<OnFail, () => string> = {
  task: () => t("tests.collections.fail.task"),
  warn: () => t("tests.collections.fail.warn"),
};
export const MODE_LABEL: Record<CollectionMode, () => string> = {
  pick: () => t("tests.collections.mode.pick"),
  all: () => t("tests.collections.mode.all"),
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validTime(s: string): boolean {
  return HHMM.test(s);
}

const CRON_DAYS: Record<PresetDays, string> = { daily: "*", weekdays: "1-5", mondays: "1" };

// The cron a preset stands for, or the kept raw cron: "0 3 * * *".
export function presetCron(f: Pick<Fields, "cron" | "days" | "time">): string {
  if (f.cron) return f.cron;
  const [h, m] = (validTime(f.time) ? f.time : DEFAULT_TIME).split(":").map(Number);
  return `${m} ${h} * * ${CRON_DAYS[f.days]}`;
}

// "HH:MM" of a cron whose minute and hour are plain numbers ("30 2 * * 0,6" → "02:30").
export function cronTime(cron: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) /.exec(cron.trim().replace(/\s+/g, " "));
  if (!m || Number(m[1]) > 59 || Number(m[2]) > 23) return DEFAULT_TIME;
  return `${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`;
}

export function fieldsOf(c: Collection): Fields {
  const preset = c.schedule_preset;
  return {
    name: c.name,
    mode: c.mode,
    trigger: c.trigger,
    days: preset?.days ?? "daily",
    time: preset?.time ?? DEFAULT_TIME,
    cron: c.trigger === "schedule" && !preset && c.schedule.trim() ? c.schedule.trim() : "",
    envIds: [...c.environment_ids],
    onFail: c.on_fail,
    caseIds: c.mode === "pick" ? [...c.case_ids] : [],
  };
}

export function draftOf(c: Collection): Draft {
  return { base: c, cur: fieldsOf(c), isNew: false };
}

// A collection that does not exist yet: the base mirrors it so nothing reads as changed.
export function newDraft(o: {
  projectId: string;
  name: string;
  caseIds: string[];
  envs: EnvRef[];
}): Draft {
  const where = o.envs.find((e) => !e.is_production) ?? o.envs.at(0);
  const envIds = where ? [where.id] : [];
  const base: Collection = {
    id: "",
    project_id: o.projectId,
    name: o.name,
    version: 0,
    position: -1,
    mode: "pick",
    trigger: "manual",
    schedule: "",
    schedule_tz: "",
    schedule_preset: null,
    environment_ids: envIds,
    environments: o.envs.filter((e) => envIds.includes(e.id)),
    on_fail: "task",
    case_ids: [...o.caseIds],
    case_count: o.caseIds.length,
    safe_count: 0,
    next_run_at: null,
    deploy_repos: [],
    last: [],
    squares: [],
    can: { edit: { allowed: true }, delete: { allowed: true }, run: { allowed: true } },
  };
  return { base, cur: fieldsOf(base), isNew: true };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

function minus(a: readonly string[], b: readonly string[]): string[] {
  const s = new Set(b);
  return a.filter((x) => !s.has(x));
}

// The fields that differ from the saved copy, in the order the foot lists them. Days and time only
// count while the collection runs on a schedule (the sentence hides them otherwise); a mode change
// swallows the member list (one change, as the prototype counts it).
export function changedFields(d: Draft): ChangeField[] {
  if (d.isNew) return [];
  const b = fieldsOf(d.base);
  const c = d.cur;
  const out: ChangeField[] = [];
  if (c.name.trim() !== b.name) out.push("name");
  if (c.trigger !== b.trigger) out.push("trigger");
  if (!sameSet(c.envIds, b.envIds)) out.push("where");
  if (c.onFail !== b.onFail) out.push("on_fail");
  if (c.trigger === "schedule") {
    if (b.cron && b.trigger === "schedule") {
      if (c.cron !== b.cron) out.push("schedule");
    } else {
      if (c.days !== b.days) out.push("days");
      if (c.time !== b.time) out.push("time");
    }
  }
  if (c.mode !== b.mode) out.push("mode");
  else if (c.mode === "pick" && !sameSet(c.caseIds, b.caseIds)) out.push("members");
  return out;
}

export function isDirty(d: Draft | undefined): boolean {
  return !!d && (d.isNew || changedFields(d).length > 0);
}

export function whereLabel(envIds: readonly string[], envs: readonly EnvRef[]): string {
  const ids = new Set(envIds);
  const picked = envs.filter((e) => ids.has(e.id));
  return picked.length ? envList(picked) : t("tests.collections.where.none");
}

// Weekday names, Sunday first as in cron, as a table of literal keys (the i18n guard reads them).
const CRON_DAY: ReadonlyArray<() => string> = [
  () => t("tests.common.schedule.days.sun"),
  () => t("tests.common.schedule.days.mon"),
  () => t("tests.common.schedule.days.tue"),
  () => t("tests.common.schedule.days.wed"),
  () => t("tests.common.schedule.days.thu"),
  () => t("tests.common.schedule.days.fri"),
  () => t("tests.common.schedule.days.sat"),
];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// The days and time of a cron with a plain minute, a plain hour and a weekday field the header
// reads too ("15 4 * * 2,4" → "los martes y jueves", "04:15"); null for anything else
// ("*/15 * * * *", "0 3 1 * *").
export function cronParts(cron: string): { days: string; time: string } | null {
  const c = cron.trim().replace(/\s+/g, " ");
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(c);
  const days = m ? cronDays(m[3]) : null;
  if (!m || !days?.size || Number(m[1]) > 59 || Number(m[2]) > 23) return null;
  const time = cronTime(c);
  if (days.size === 7) return { days: DAYS_LABEL.daily(), time };
  if (days.size === 5 && [1, 2, 3, 4, 5].every((d) => days.has(d)))
    return { days: DAYS_LABEL.weekdays(), time };
  const names = WEEK_ORDER.filter((d) => days.has(d)).map((d) => CRON_DAY[d]());
  return { days: t("tests.collections.cron_days", { days: listOf(names) }), time };
}

// A cron that is not a preset, as the sentence writes it: "los martes y jueves a las 04:15", the
// way the card's header says it; one this cannot read stays as itself ("*/15 * * * *").
export function cronLabel(cron: string): string {
  const p = cronParts(cron);
  return p ? t("tests.collections.draft.preset", p) : cron;
}

// "EV-3, EV-4, EV-5" or, past four, "EV-3, EV-4, EV-5 y 2 más".
export function keyList(keys: readonly string[]): string {
  if (keys.length <= 4) return keys.join(", ");
  return t("tests.collections.draft.keys_more", {
    keys: keys.slice(0, 3).join(", "),
    count: keys.length - 3,
  });
}

export function changes(d: Draft, lx: Lexicon): Change[] {
  const b = fieldsOf(d.base);
  const c = d.cur;
  return changedFields(d).map((field): Change => {
    switch (field) {
      case "name":
        return { field, before: b.name, after: c.name.trim() };
      case "trigger":
        return { field, before: TRIGGER_LABEL[b.trigger](), after: TRIGGER_LABEL[c.trigger]() };
      case "where":
        return {
          field,
          before: whereLabel(b.envIds, lx.envs),
          after: whereLabel(c.envIds, lx.envs),
        };
      case "on_fail":
        return { field, before: FAIL_LABEL[b.onFail](), after: FAIL_LABEL[c.onFail]() };
      case "schedule":
        return {
          field,
          before: cronLabel(b.cron),
          after: c.cron
            ? cronLabel(c.cron)
            : t("tests.collections.draft.preset", { days: DAYS_LABEL[c.days](), time: c.time }),
        };
      case "days":
        return { field, before: DAYS_LABEL[b.days](), after: DAYS_LABEL[c.days]() };
      case "time":
        return { field, before: b.time, after: c.time };
      case "mode":
        return {
          field,
          before: MODE_LABEL[b.mode](),
          after: MODE_LABEL[c.mode](),
          from: lx.count(b.mode, b.caseIds),
          to: lx.count(c.mode, c.caseIds),
        };
      case "members":
        return {
          field,
          before: "",
          after: "",
          added: minus(c.caseIds, b.caseIds).map((id) => lx.keyOf(id)),
          removed: minus(b.caseIds, c.caseIds).map((id) => lx.keyOf(id)),
        };
    }
  });
}

export type SaveBody = CollectionPatch & { version: number };

// Only what the person changed, plus the version the edit started from. A schedule is sent as a
// preset (the API converts it to cron); case_ids carries the whole member list when it changed.
export function patchOf(d: Draft, tz: string): SaveBody {
  const out: SaveBody = { version: d.base.version };
  const c = d.cur;
  const fields = new Set(changedFields(d));
  if (fields.has("name")) out.name = c.name.trim();
  if (fields.has("trigger")) {
    out.trigger = c.trigger;
    if (c.trigger === "schedule") {
      if (c.cron) out.schedule = c.cron;
      else out.schedule_preset = { days: c.days, time: c.time };
      if (d.base.trigger !== "schedule" || !d.base.schedule_tz) out.schedule_tz = tz;
    }
  } else if (fields.has("schedule") || fields.has("days") || fields.has("time")) {
    if (c.cron) out.schedule = c.cron;
    else out.schedule_preset = { days: c.days, time: c.time };
  }
  if (fields.has("where")) out.environment_ids = [...c.envIds];
  if (fields.has("on_fail")) out.on_fail = c.onFail;
  if (fields.has("mode")) {
    out.mode = c.mode;
    if (c.mode === "pick") out.case_ids = [...c.caseIds];
  }
  if (fields.has("members")) out.case_ids = [...c.caseIds];
  return out;
}

// The POST body of "Crear colección" and "Duplicar".
export function inputOf(f: Fields, tz: string): CollectionInput {
  const out: CollectionInput = {
    name: f.name.trim(),
    mode: f.mode,
    trigger: f.trigger,
    environment_ids: [...f.envIds],
    on_fail: f.onFail,
  };
  if (f.trigger === "schedule") {
    if (f.cron) out.schedule = f.cron;
    else out.schedule_preset = { days: f.days, time: f.time };
    out.schedule_tz = tz;
  }
  if (f.mode === "pick") out.case_ids = [...f.caseIds];
  return out;
}

// After a 409 (or a store change): the fresh copy, with every field the person touched laid on
// top. Members merge as set operations, so a case someone else added stays.
export function rebase(d: Draft, fresh: Collection): Draft {
  const old = fieldsOf(d.base);
  const mine = d.cur;
  const out = fieldsOf(fresh);
  if (mine.name !== old.name) out.name = mine.name;
  if (mine.trigger !== old.trigger) out.trigger = mine.trigger;
  if (mine.onFail !== old.onFail) out.onFail = mine.onFail;
  if (mine.days !== old.days || mine.time !== old.time || mine.cron !== old.cron) {
    out.days = mine.days;
    out.time = mine.time;
    out.cron = mine.cron;
  }
  if (!sameSet(mine.envIds, old.envIds)) out.envIds = [...mine.envIds];
  if (mine.mode !== old.mode) out.mode = mine.mode;
  if (out.mode === "pick") {
    const added = minus(mine.caseIds, old.caseIds);
    const removed = new Set(minus(old.caseIds, mine.caseIds));
    const kept = out.caseIds.filter((id) => !removed.has(id));
    out.caseIds = [...kept, ...minus(added, kept)];
  }
  return { base: fresh, cur: out, isNew: d.isNew };
}

// ---------------------------------------------------------------- next run

const WEEKDAY_OK: Record<PresetDays, (day: number) => boolean> = {
  daily: () => true,
  weekdays: (day) => day >= 1 && day <= 5,
  mondays: (day) => day === 1,
};

// The next local time a preset fires after `now`.
export function nextPresetRun(days: PresetDays, time: string, now: Date): Date {
  const [h, m] = (validTime(time) ? time : DEFAULT_TIME).split(":").map(Number);
  for (let i = 0; i < 8; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, m);
    if (d.getTime() > now.getTime() && WEEKDAY_OK[days](d.getDay())) return d;
  }
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, m);
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// "hoy a las 22:00", "mañana a las 03:00", "el lunes a las 03:00", "el 28/12 a las 03:00".
export function nextWhenText(at: Date, now: Date): string {
  const hh = String(at.getHours()).padStart(2, "0");
  const mm = String(at.getMinutes()).padStart(2, "0");
  const time = `${hh}:${mm}`;
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  if (days <= 0) return t("tests.collections.next.today", { time });
  if (days === 1) return t("tests.collections.next.tomorrow", { time });
  if (days < 7) {
    const weekday = at.toLocaleDateString(locale, { weekday: "long" });
    return t("tests.collections.next.weekday", { weekday, time });
  }
  const day = at.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });
  return t("tests.collections.next.day", { day, time });
}
