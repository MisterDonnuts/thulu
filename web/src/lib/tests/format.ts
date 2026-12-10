// Short dates, schedule summaries and environment lists, the way Pruebas writes them.

import { locale, t } from "../../i18n";
import { listOf } from "../format";
import { fmtClock } from "../time";

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// "02/12" or "12/02/25" in the locale's order. ICU writes Spanish 2-digit days as "2/12", so the
// day and the month are padded here.
function dayDigits(d: Date, now: Date): string {
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: d.getFullYear() === now.getFullYear() ? undefined : "2-digit",
  })
    .formatToParts(d)
    .map((p) => (p.type === "day" || p.type === "month" ? p.value.padStart(2, "0") : p.value))
    .join("");
}

// "hoy 03:00", "ayer 17:20", "28/11 03:00" (with the year when it is not this one). Local time.
export function whenShort(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return "";
  const time = fmtClock(iso);
  if (sameDay(d, now)) return t("tests.common.when.today", { time });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, yesterday)) return t("tests.common.when.yesterday", { time });
  return t("tests.common.when.day", { day: dayDigits(d, now), time });
}

const CRON_TIME = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/;

function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

// The wall clock a zone shows at an instant, to compare zones by what they show.
function wallClock(tz: string, d: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(d);
}

// Two zone names that tell the same time: an IANA alias ("America/Buenos_Aires" for
// "America/Argentina/Buenos_Aires") is not a different zone. Checked now and at both solstices so
// zones that only differ in summer time do not match.
export function sameZone(a: string, b: string, now: Date = new Date()): boolean {
  if (a === b) return true;
  const y = now.getUTCFullYear();
  const at = [now, new Date(Date.UTC(y, 0, 15, 12)), new Date(Date.UTC(y, 6, 15, 12))];
  try {
    return at.every((d) => wallClock(a, d) === wallClock(b, d));
  } catch {
    return false;
  }
}

// Weekday names for "Los martes y jueves" / "Tuesdays and Thursdays", Monday first, as a table of
// literal keys (the i18n guard reads them). Index 0 is Sunday, as in cron.
const DAY_NAME: ReadonlyArray<() => string> = [
  () => t("tests.common.schedule.days.sun"),
  () => t("tests.common.schedule.days.mon"),
  () => t("tests.common.schedule.days.tue"),
  () => t("tests.common.schedule.days.wed"),
  () => t("tests.common.schedule.days.thu"),
  () => t("tests.common.schedule.days.fri"),
  () => t("tests.common.schedule.days.sat"),
];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// The days a cron day-of-week field names ("2,4", "1-3", "6,0", "*"), Sunday as 0 (7 is Sunday
// too); null for steps or anything else this does not read.
export function cronDays(field: string): Set<number> | null {
  if (field === "*") return new Set([0, 1, 2, 3, 4, 5, 6]);
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a > 7 || b > 7 || b < a) return null;
    for (let d = a; d <= b; d++) out.add(d % 7);
  }
  return out;
}

function presetText(cron: string): string {
  const c = cron.trim().replace(/\s+/g, " ");
  const m = CRON_TIME.exec(c);
  const days = m ? cronDays(m[3]) : null;
  if (!m || !days || Number(m[1]) > 59 || Number(m[2]) > 23) {
    return c ? t("tests.common.schedule.cron", { cron: c }) : t("tests.common.schedule.none");
  }
  const time = `${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`;
  if (days.size === 7) return t("tests.common.schedule.daily", { time });
  if (days.size === 5 && [1, 2, 3, 4, 5].every((d) => days.has(d))) {
    return t("tests.common.schedule.weekdays", { time });
  }
  const names = WEEK_ORDER.filter((d) => days.has(d)).map((d) => DAY_NAME[d]());
  return t("tests.common.schedule.on_days", { days: listOf(names), time });
}

// When a collection runs: "Después de cada deploy", "Todos los días a las 03:00", "A mano". The
// zone is named only when it does not tell the browser's time.
export function scheduleText(trigger: string, schedule: string, tz: string): string {
  switch (trigger) {
    case "deploy":
      return t("tests.common.schedule.deploy");
    case "manual":
      return t("tests.common.schedule.manual");
    case "schedule": {
      const when = presetText(schedule);
      return tz && !sameZone(tz, browserZone())
        ? t("tests.common.schedule.with_tz", { when, tz })
        : when;
    }
    default:
      return "";
  }
}

// "Staging y Producción".
export function envList(envs: ReadonlyArray<{ label: string }>): string {
  return listOf(envs.map((e) => e.label));
}

// "Staging o Producción": after a negation ("Ninguna llegó a …") or a choice.
export function envOrList(envs: ReadonlyArray<{ label: string }>): string {
  return new Intl.ListFormat(locale, { style: "long", type: "disjunction" }).format(
    envs.map((e) => e.label),
  );
}

// "28/11" (with the year when it is not this one). Local time.
export function dayShort(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return "";
  return dayDigits(d, now);
}

// Since when something holds: "hoy 03:00", "ayer", "el 06/12". Reads after "desde".
export function whenSince(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return "";
  if (sameDay(d, now)) return t("tests.common.since.today", { time: fmtClock(iso) });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, yesterday)) return t("tests.common.since.yesterday");
  return t("tests.common.since.day", { day: dayShort(iso, now) });
}

// A share as a whole percentage: "97 %" in Spanish, "97%" in English.
export function pctWhole(part: number, whole: number): string {
  if (!whole) return "";
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(
    part / whole,
  );
}

// What a blocked run lacked, as it reads after "bloqueado desde ayer: ": "falta una cuenta de
// prueba". A kind the table does not know falls back to the need's own label.
export function needMissing(kind: string, label = ""): string {
  switch (kind) {
    case "account":
      return t("tests.common.need.missing.account");
    case "third_party_account":
      return t("tests.common.need.missing.third_party_account");
    case "device":
      return t("tests.common.need.missing.device");
    case "environment":
      return t("tests.common.need.missing.environment");
    case "judgment":
      return t("tests.common.need.missing.judgment");
    default:
      return label.trim() ? t("tests.common.need.missing.label", { label: label.trim() }) : "";
  }
}

// The short word of a need kind in Resumen's blocked bar: "Cuenta 9", "Entorno 7".
export function needShort(kind: string): string {
  switch (kind) {
    case "account":
      return t("tests.common.need.short.account");
    case "third_party_account":
      return t("tests.common.need.short.third_party_account");
    case "device":
      return t("tests.common.need.short.device");
    case "environment":
      return t("tests.common.need.short.environment");
    case "judgment":
      return t("tests.common.need.short.judgment");
    default:
      return t("tests.common.need.short.other");
  }
}

// A run's length the way the prototype writes it: "48 s", "4 min 50 s", "2 min". Empty for none.
export function durationText(ms: number | null | undefined): string {
  if (!ms || ms < 0) return "";
  const total = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (!m) return t("tests.common.duration.s", { s });
  if (!s) return t("tests.common.duration.min", { m });
  return t("tests.common.duration.min_s", { m, s });
}

// Search text without case or accents: "titulo" finds "título", as people type without accents.
export function folded(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
