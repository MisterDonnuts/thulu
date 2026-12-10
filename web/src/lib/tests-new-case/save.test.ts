import { describe, expect, it, vi } from "vitest";

vi.mock("virtual:octopus-messages", async () => {
  const { loadMessages } = await import("../../../i18n.vite.mjs");
  return { locale: "es", sourceLocale: "en", locales: ["en", "es"], messages: loadMessages("es") };
});

const { describeRuns, initialChoice, runsDoneText, saveBody, unsafeText } = await import("./save");
import type { Proposal, ProposedCollection, SavedRun } from "./api";
import type { EnvRef } from "../tests-api";

const staging: EnvRef = { id: "e1", label: "Staging", kind: "project", is_production: false };

const col = (o: Partial<ProposedCollection>): ProposedCollection => ({
  id: "c",
  name: "Colección",
  mode: "pick",
  trigger: "schedule",
  schedule: "",
  schedule_tz: "",
  schedule_preset: null,
  next_run_at: null,
  environments: [staging],
  checked: true,
  locked: false,
  ...o,
});

const night = col({
  id: "n",
  name: "Completa de noche",
  schedule_preset: { days: "daily", time: "03:00" },
});
const weekdays = col({
  id: "w",
  name: "Mañanas",
  schedule_preset: { days: "weekdays", time: "09:30" },
});
const deploy = col({ id: "d", name: "Humo", trigger: "deploy" });

describe("describeRuns", () => {
  it("says de noche for a preset between 20:00 and 06:59", () => {
    expect(describeRuns([night], false)).toBe("corre de noche");
    expect(
      describeRuns([col({ schedule_preset: { days: "mondays", time: "20:00" } })], false),
    ).toBe("corre de noche");
  });

  it("names the days and the time of a daytime preset", () => {
    expect(describeRuns([weekdays], false)).toBe("corre de lunes a viernes a las 09:30");
  });

  it("names the collection of a raw cron and of a manual one", () => {
    expect(describeRuns([col({ name: "Rara", schedule: "*/5 * * * *" })], false)).toBe(
      "corre en Rara",
    );
    expect(describeRuns([col({ name: "Regresión", trigger: "manual" })], false)).toBe(
      "a mano en Regresión",
    );
  });

  it("adds the deploy only with production on", () => {
    expect(describeRuns([night, deploy], true)).toBe("corre de noche y después de cada deploy");
    expect(describeRuns([night, deploy], false)).toBe("corre de noche");
  });

  it("puts the schedules before the deploy whatever the collections' order", () => {
    expect(describeRuns([deploy, night], true)).toBe("corre de noche y después de cada deploy");
  });

  it("leaves out a collection without an environment, which never runs", () => {
    const bare = col({ ...night, environments: [] });
    expect(describeRuns([bare, deploy], true)).toBe("después de cada deploy");
    expect(describeRuns([col({ ...night, environments: null })], false)).toBe(
      "sólo cuando lo corras a mano",
    );
  });

  it("says when nothing runs it", () => {
    expect(describeRuns([], false)).toBe("sólo cuando lo corras a mano");
    expect(describeRuns([col({ checked: false })], true)).toBe("sólo cuando lo corras a mano");
  });
});

describe("runsDoneText", () => {
  const now = new Date(2026, 11, 9, 15, 0);

  it("says esta noche for tonight's run and the next deploy", () => {
    const at = new Date(2026, 11, 10, 3, 0).toISOString();
    expect(
      runsDoneText(
        [
          {
            collection_id: "n",
            name: "Noche",
            trigger: "schedule",
            next_run_at: at,
            environments: [staging],
          },
          {
            collection_id: "d",
            name: "Humo",
            trigger: "deploy",
            next_run_at: null,
            environments: [staging],
          },
        ],
        now,
      ),
    ).toBe("Corre esta noche a las 03:00 y en el próximo deploy.");
  });

  it("agrees with the line before the save: a run without an environment is left out", () => {
    const runs: SavedRun[] = [
      {
        collection_id: "n",
        name: "Completa de noche",
        trigger: "schedule",
        next_run_at: null,
        environments: [],
      },
      {
        collection_id: "d",
        name: "Humo",
        trigger: "deploy",
        next_run_at: null,
        environments: [staging],
      },
    ];
    expect(runsDoneText(runs, now)).toBe("Corre en el próximo deploy.");
    expect(runsDoneText([{ ...runs[1], environments: [] }], now)).toBe(
      "Corre sólo cuando lo corras a mano.",
    );
  });

  it("says when nothing runs it", () => {
    expect(runsDoneText([], now)).toBe("Corre sólo cuando lo corras a mano.");
  });
});

describe("unsafeText", () => {
  it("names the write the replay sent", () => {
    expect(
      unsafeText({ code: "writes", args: { method: "PATCH", path: "/preferences", more: 0 } }),
    ).toBe(
      "Mandó PATCH /preferences, que cambia datos. Activalo sólo si en producción usás una cuenta descartable.",
    );
  });

  it("is empty for a read-only proposal", () => {
    expect(unsafeText({ code: "read_only", args: {} })).toBe("");
  });
});

describe("saveBody", () => {
  const proposal: Proposal = {
    feature: { id: "", name: "Apariencia" },
    safe_for_prod: false,
    safe_reason: { code: "writes", args: {} },
    production_envs: [],
    other_envs: [],
    collections: [
      col({ id: "all", mode: "all", locked: true }),
      col({ id: "pick", checked: false }),
      { ...deploy, checked: false },
    ],
  };

  it("sends a new feature by name and leaves locked collections out", () => {
    const c = initialChoice(proposal);
    c.checked.add("pick");
    expect(saveBody(proposal, c)).toEqual({
      feature_id: "",
      new_feature_name: "Apariencia",
      safe_for_prod: false,
      collection_ids: ["pick"],
    });
  });
});
