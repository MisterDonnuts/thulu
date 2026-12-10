import { describe, expect, it, vi } from "vitest";

import type { Fields } from "../collections-draft";

vi.mock("virtual:octopus-messages", async () => {
  const { loadMessages } = await import("../../../../i18n.vite.mjs");
  return { locale: "es", sourceLocale: "en", locales: ["en", "es"], messages: loadMessages("es") };
});

const { sentenceParts } = await import("./collections");

const f: Fields = {
  name: "Smoke",
  mode: "pick",
  trigger: "deploy",
  days: "daily",
  time: "03:00",
  cron: "",
  envIds: ["env-stg"],
  onFail: "task",
  caseIds: [],
};

describe("the Cuándo corre sentence in Spanish", () => {
  it("puts the tokens where the Spanish sentence names them", () => {
    expect(sentenceParts(f)).toEqual([
      "Corre ",
      "when",
      " en ",
      "where",
      ". Si falla, ",
      "fail",
      ".",
    ]);
    expect(sentenceParts({ ...f, trigger: "schedule" })).toEqual([
      "Corre ",
      "when",
      ": ",
      "days",
      " a las ",
      "time",
      ", en ",
      "where",
      ". Si falla, ",
      "fail",
      ".",
    ]);
    expect(sentenceParts({ ...f, trigger: "schedule", cron: "30 2 * * 0,6" })).toEqual([
      "Corre ",
      "when",
      ": ",
      "cron",
      ", en ",
      "where",
      ". Si falla, ",
      "fail",
      ".",
    ]);
    expect(sentenceParts({ ...f, trigger: "manual" })).toEqual([
      "Corre ",
      "when",
      ", cuando alguien toca Correr ahora, en ",
      "where",
      ". Si falla, ",
      "fail",
      ".",
    ]);
  });
});
