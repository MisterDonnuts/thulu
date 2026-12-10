import { describe, expect, it, vi } from "vitest";

vi.mock("virtual:octopus-messages", async () => {
  const { loadMessages } = await import("../../../i18n.vite.mjs");
  return { locale: "es", sourceLocale: "en", locales: ["en", "es"], messages: loadMessages("es") };
});

const { envList, envOrList, scheduleText, whenShort } = await import("./format");

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const local = (y: number, mo: number, d: number, h: number, mi: number) =>
  new Date(y, mo - 1, d, h, mi).toISOString();

describe("Pruebas dates and schedules in Spanish", () => {
  const now = new Date(2026, 11, 9, 15, 30);

  it("writes hoy, ayer and day/month", () => {
    expect(whenShort(local(2026, 12, 9, 3, 0), now)).toBe("hoy 03:00");
    expect(whenShort(local(2026, 12, 8, 17, 20), now)).toBe("ayer 17:20");
    expect(whenShort(local(2026, 11, 28, 3, 0), now)).toBe("28/11 03:00");
    expect(whenShort(local(2026, 12, 2, 3, 0), now)).toBe("02/12 03:00");
  });

  it("writes the collection schedules as the prototype does", () => {
    expect(scheduleText("deploy", "", zone)).toBe("Después de cada deploy");
    expect(scheduleText("manual", "", zone)).toBe("A mano");
    expect(scheduleText("schedule", "0 3 * * *", zone)).toBe("Todos los días a las 03:00");
    expect(scheduleText("schedule", "0 6 * * 1-5", zone)).toBe("De lunes a viernes a las 06:00");
    expect(scheduleText("schedule", "0 3 * * 1", zone)).toBe("Los lunes a las 03:00");
    expect(scheduleText("schedule", "15 4 * * 2,4", zone)).toBe("Los martes y jueves a las 04:15");
    expect(scheduleText("schedule", "0 9 * * 7,6", zone)).toBe(
      "Los sábados y domingos a las 09:00",
    );
  });

  it("joins environments with y", () => {
    expect(envList([{ label: "Staging" }, { label: "Producción" }])).toBe("Staging y Producción");
  });

  it("joins with o after a negation", () => {
    expect(envOrList([{ label: "E2E example" }, { label: "E2E prod" }])).toBe(
      "E2E example o E2E prod",
    );
  });
});
