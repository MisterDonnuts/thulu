import { describe, expect, it, vi } from "vitest";

import type { Collection, EnvRef } from "../tests-api";

vi.mock("virtual:octopus-messages", async () => {
  const { loadMessages } = await import("../../../i18n.vite.mjs");
  return { locale: "es", sourceLocale: "en", locales: ["en", "es"], messages: loadMessages("es") };
});

const {
  changedFields,
  changes,
  cronLabel,
  cronTime,
  draftOf,
  inputOf,
  isDirty,
  keyList,
  newDraft,
  nextPresetRun,
  nextWhenText,
  patchOf,
  presetCron,
  rebase,
} = await import("./collections-draft");

const staging: EnvRef = { id: "env-stg", label: "Staging", kind: "project", is_production: false };
const prod: EnvRef = { id: "env-prod", label: "Producción", kind: "project", is_production: true };
const envs = [staging, prod];

function col(over: Partial<Collection> = {}): Collection {
  return {
    id: "col-1",
    project_id: "p1",
    name: "Pagos",
    version: 4,
    position: 0,
    mode: "pick",
    trigger: "deploy",
    schedule: "",
    schedule_tz: "",
    schedule_preset: null,
    environment_ids: ["env-stg"],
    environments: [staging],
    on_fail: "task",
    case_ids: ["c1", "c2", "c3", "c4", "c5", "c6"],
    case_count: 6,
    safe_count: 4,
    next_run_at: null,
    deploy_repos: ["web-app"],
    last: [],
    squares: [],
    can: { edit: { allowed: true }, delete: { allowed: true }, run: { allowed: true } },
    ...over,
  };
}

const lx = {
  envs,
  keyOf: (id: string) => `EV-${id.slice(1)}`,
  count: (mode: string, ids: string[]) => (mode === "all" ? 34 : ids.length),
};

describe("collection draft", () => {
  it("is clean until a field differs from the saved copy", () => {
    const d = draftOf(col());
    expect(changedFields(d)).toEqual([]);
    expect(isDirty(d)).toBe(false);
    d.cur.envIds = ["env-prod", "env-stg"];
    expect(changedFields(d)).toEqual(["where"]);
    d.cur.envIds = ["env-stg"];
    expect(isDirty(d)).toBe(false);
  });

  it("names each changed field with its before and after", () => {
    const d = draftOf(col());
    d.cur.name = "Pagos y cobros ";
    d.cur.trigger = "schedule";
    d.cur.envIds = ["env-stg", "env-prod"];
    d.cur.onFail = "warn";
    d.cur.days = "weekdays";
    d.cur.time = "06:00";
    const got = changes(d, lx);
    expect(got.map((c) => c.field)).toEqual([
      "name",
      "trigger",
      "where",
      "on_fail",
      "days",
      "time",
    ]);
    expect(got[0]).toMatchObject({ before: "Pagos", after: "Pagos y cobros" });
    expect(got[1]).toMatchObject({ before: "después de cada deploy", after: "con un horario" });
    expect(got[2]).toMatchObject({ before: "Staging", after: "Staging y Producción" });
    expect(got[3]).toMatchObject({
      before: "crea una tarea para investigar",
      after: "sólo avisa en el Resumen",
    });
    expect(got[4]).toMatchObject({ before: "todos los días", after: "de lunes a viernes" });
    expect(got[5]).toMatchObject({ before: "03:00", after: "06:00" });
  });

  it("ignores days and time while the collection does not run on a schedule", () => {
    const d = draftOf(col());
    d.cur.days = "mondays";
    d.cur.time = "22:00";
    expect(changedFields(d)).toEqual([]);
  });

  it("lists added and removed keys, cut past four with y N más", () => {
    const d = draftOf(col());
    d.cur.caseIds = ["c1", "c7", "c8", "c9", "c10", "c11"];
    const [m] = changes(d, lx);
    expect(m.field).toBe("members");
    expect(m.added).toEqual(["EV-7", "EV-8", "EV-9", "EV-10", "EV-11"]);
    expect(m.removed).toEqual(["EV-2", "EV-3", "EV-4", "EV-5", "EV-6"]);
    expect(keyList(m.added ?? [])).toBe("EV-7, EV-8, EV-9 y 2 más");
    expect(keyList(["EV-1", "EV-2", "EV-3", "EV-4"])).toBe("EV-1, EV-2, EV-3, EV-4");
  });

  it("counts a mode change and its members as one change, de 6 a 34", () => {
    const d = draftOf(col());
    d.cur.mode = "all";
    d.cur.caseIds = [];
    const got = changes(d, lx);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      field: "mode",
      before: "los casos que elijas",
      after: "toda la biblioteca",
      from: 6,
      to: 34,
    });
  });

  it("reads a custom cron in words, as the header does, and one it cannot read as itself", () => {
    expect(cronLabel("15 4 * * 2,4")).toBe("los martes y jueves a las 04:15");
    expect(cronLabel("30 2 * * 6,0")).toBe("los sábados y domingos a las 02:30");
    expect(cronLabel("0 9 * * 1-3")).toBe("los lunes, martes y miércoles a las 09:00");
    expect(cronLabel("0 9 * * 1-5")).toBe("de lunes a viernes a las 09:00");
    expect(cronLabel("5 7  * * *")).toBe("todos los días a las 07:05");
    expect(cronLabel("*/15 * * * *")).toBe("*/15 * * * *");
    expect(cronLabel("0 3 1 * *")).toBe("0 3 1 * *");
  });

  it("keeps a raw cron as one schedule change and reads it in words", () => {
    const d = draftOf(col({ trigger: "schedule", schedule: "30 2 * * 0,6", schedule_tz: "UTC" }));
    expect(d.cur.cron).toBe("30 2 * * 0,6");
    expect(cronTime(d.cur.cron)).toBe("02:30");
    d.cur.cron = "";
    d.cur.days = "daily";
    d.cur.time = "03:00";
    const [c] = changes(d, lx);
    expect(c).toMatchObject({
      field: "schedule",
      before: "los sábados y domingos a las 02:30",
      after: "todos los días a las 03:00",
    });
    expect(presetCron(d.cur)).toBe("0 3 * * *");
  });
});

describe("patchOf", () => {
  it("sends only the changed fields plus the version the edit started from", () => {
    const d = draftOf(col());
    expect(patchOf(d, "America/Argentina/Buenos_Aires")).toEqual({ version: 4 });
    d.cur.onFail = "warn";
    d.cur.caseIds = ["c1", "c2"];
    expect(patchOf(d, "UTC")).toEqual({ version: 4, on_fail: "warn", case_ids: ["c1", "c2"] });
  });

  it("sends a preset and the zone when the trigger moves to a schedule", () => {
    const d = draftOf(col());
    d.cur.trigger = "schedule";
    d.cur.days = "weekdays";
    d.cur.time = "06:00";
    expect(patchOf(d, "America/Argentina/Buenos_Aires")).toEqual({
      version: 4,
      trigger: "schedule",
      schedule_preset: { days: "weekdays", time: "06:00" },
      schedule_tz: "America/Argentina/Buenos_Aires",
    });
  });

  it("sends only the preset when a scheduled collection changes its time", () => {
    const d = draftOf(
      col({
        trigger: "schedule",
        schedule: "0 3 * * *",
        schedule_tz: "UTC",
        schedule_preset: { days: "daily", time: "03:00" },
      }),
    );
    d.cur.time = "22:00";
    expect(patchOf(d, "Europe/Madrid")).toEqual({
      version: 4,
      schedule_preset: { days: "daily", time: "22:00" },
    });
  });

  it("sends the mode and, back to picking, the member list", () => {
    const all = draftOf(col({ mode: "all", case_ids: [] }));
    all.cur.mode = "pick";
    all.cur.caseIds = ["c1"];
    expect(patchOf(all, "UTC")).toEqual({ version: 4, mode: "pick", case_ids: ["c1"] });
  });
});

describe("rebase after a 409", () => {
  it("lays the person's fields over the fresh copy and merges members", () => {
    const d = draftOf(col());
    d.cur.onFail = "warn";
    d.cur.caseIds = ["c1", "c2", "c3", "c4", "c5", "c9"];
    const fresh = col({
      version: 5,
      name: "Pagos (web)",
      case_ids: ["c1", "c2", "c3", "c4", "c5", "c6", "c7"],
    });
    const r = rebase(d, fresh);
    expect(r.base.version).toBe(5);
    expect(r.cur.name).toBe("Pagos (web)");
    expect(r.cur.onFail).toBe("warn");
    expect(r.cur.caseIds).toEqual(["c1", "c2", "c3", "c4", "c5", "c7", "c9"]);
    expect(patchOf(r, "UTC")).toEqual({
      version: 5,
      on_fail: "warn",
      case_ids: ["c1", "c2", "c3", "c4", "c5", "c7", "c9"],
    });
  });
});

describe("new collections", () => {
  it("start on the first non-production env, manual, with the cases picked", () => {
    const d = newDraft({
      projectId: "p1",
      name: "Nueva colección",
      caseIds: ["c1", "c2"],
      envs: [prod, staging],
    });
    expect(d.isNew).toBe(true);
    expect(isDirty(d)).toBe(true);
    expect(changedFields(d)).toEqual([]);
    expect(d.cur).toMatchObject({
      trigger: "manual",
      envIds: ["env-stg"],
      onFail: "task",
      mode: "pick",
    });
    expect(inputOf(d.cur, "UTC")).toEqual({
      name: "Nueva colección",
      mode: "pick",
      trigger: "manual",
      environment_ids: ["env-stg"],
      on_fail: "task",
      case_ids: ["c1", "c2"],
    });
  });
});

describe("next run", () => {
  const wed = new Date(2026, 11, 9, 15, 30);

  it("finds the next time a preset fires", () => {
    expect(nextPresetRun("daily", "22:00", wed)).toEqual(new Date(2026, 11, 9, 22, 0));
    expect(nextPresetRun("daily", "03:00", wed)).toEqual(new Date(2026, 11, 10, 3, 0));
    expect(nextPresetRun("mondays", "03:00", wed)).toEqual(new Date(2026, 11, 14, 3, 0));
  });

  it("writes hoy, mañana and the weekday", () => {
    expect(nextWhenText(new Date(2026, 11, 9, 22, 0), wed)).toBe("hoy a las 22:00");
    expect(nextWhenText(new Date(2026, 11, 10, 3, 0), wed)).toBe("mañana a las 03:00");
    expect(nextWhenText(new Date(2026, 11, 14, 3, 0), wed)).toBe("el lunes a las 03:00");
  });
});
