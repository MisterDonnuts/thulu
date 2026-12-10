import { describe, expect, it } from "vitest";

import {
  dayShort,
  envList,
  envOrList,
  folded,
  needMissing,
  needShort,
  pctWhole,
  sameZone,
  scheduleText,
  whenShort,
  whenSince,
} from "./format";

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const local = (y: number, mo: number, d: number, h: number, mi: number) =>
  new Date(y, mo - 1, d, h, mi).toISOString();

describe("whenShort in English", () => {
  const now = new Date(2026, 11, 9, 15, 30);

  it("says today and yesterday with the clock", () => {
    expect(whenShort(local(2026, 12, 9, 3, 0), now)).toBe("today 03:00");
    expect(whenShort(local(2026, 12, 8, 17, 20), now)).toBe("yesterday 17:20");
  });

  it("writes the day and month before that, and the year when it is another one", () => {
    expect(whenShort(local(2026, 11, 28, 3, 0), now)).toBe("11/28 03:00");
    expect(whenShort(local(2025, 11, 28, 3, 0), now)).toBe("11/28/25 03:00");
  });

  it("crosses a month edge for yesterday", () => {
    expect(whenShort(local(2026, 11, 30, 23, 59), new Date(2026, 11, 1, 0, 5))).toBe(
      "yesterday 23:59",
    );
  });

  it("leaves an empty or broken date empty", () => {
    expect(whenShort("", now)).toBe("");
    expect(whenShort("nope", now)).toBe("");
  });
});

describe("scheduleText in English", () => {
  it("names deploy and manual collections", () => {
    expect(scheduleText("deploy", "", zone)).toBe("After every deploy");
    expect(scheduleText("manual", "", zone)).toBe("By hand");
  });

  it("reads the three presets and keeps any other cron as text", () => {
    expect(scheduleText("schedule", "0 3 * * *", zone)).toBe("Every day at 03:00");
    expect(scheduleText("schedule", "30 6 * * 1-5", zone)).toBe("Monday to Friday at 06:30");
    expect(scheduleText("schedule", "0 22 * * 1", zone)).toBe("Mondays at 22:00");
    expect(scheduleText("schedule", "15 4 * * 2,4", zone)).toBe("Tuesdays and Thursdays at 04:15");
    expect(scheduleText("schedule", "0 9 * * 6,0", zone)).toBe("Saturdays and Sundays at 09:00");
    expect(scheduleText("schedule", "0 9 * * 1-3", zone)).toBe(
      "Mondays, Tuesdays, and Wednesdays at 09:00",
    );
    expect(scheduleText("schedule", "0 3 * * 0-6", zone)).toBe("Every day at 03:00");
    expect(scheduleText("schedule", "0 3 * * 1,2,3,4,5", zone)).toBe("Monday to Friday at 03:00");
    expect(scheduleText("schedule", "0 3 1 * *", zone)).toBe("On the schedule 0 3 1 * *");
    expect(scheduleText("schedule", "0 3 * * */2", zone)).toBe("On the schedule 0 3 * * */2");
    expect(scheduleText("schedule", "0 */4 * * *", zone)).toBe("On the schedule 0 */4 * * *");
    expect(scheduleText("schedule", "", zone)).toBe("No schedule");
  });

  it("names the zone only when it is not the browser's", () => {
    const other = zone === "Asia/Tokyo" ? "Europe/Madrid" : "Asia/Tokyo";
    expect(scheduleText("schedule", "0 3 * * *", other)).toBe(`Every day at 03:00 (${other})`);
  });

  it("takes an IANA alias of a zone for the same zone", () => {
    expect(sameZone("America/Argentina/Buenos_Aires", "America/Buenos_Aires")).toBe(true);
    expect(sameZone("Asia/Calcutta", "Asia/Kolkata")).toBe(true);
    expect(sameZone("Europe/Madrid", "Africa/Lagos")).toBe(false); // same in winter only
    expect(sameZone("UTC", "America/Buenos_Aires")).toBe(false);
    expect(sameZone("Nowhere/Zone", "UTC")).toBe(false);
  });

  it("has nothing to say about a trigger it does not know", () => {
    expect(scheduleText("task", "", zone)).toBe("");
  });
});

describe("envList", () => {
  it("joins labels in the build's language", () => {
    expect(envList([{ label: "Staging" }, { label: "Production" }])).toBe("Staging and Production");
    expect(envList([{ label: "Staging" }])).toBe("Staging");
  });

  it("joins with or after a negation", () => {
    expect(envOrList([{ label: "E2E example" }, { label: "E2E prod" }])).toBe(
      "E2E example or E2E prod",
    );
    expect(envOrList([{ label: "Staging" }])).toBe("Staging");
  });
});

describe("Pruebas helpers added with the views", () => {
  const now = new Date(2026, 11, 9, 15, 30);

  it("writes a short day, with the year only when it is another one", () => {
    expect(dayShort(local(2026, 11, 28, 3, 0), now)).toBe("11/28");
    expect(dayShort(local(2025, 11, 28, 3, 0), now)).toBe("11/28/25");
    expect(dayShort("", now)).toBe("");
  });

  it("says since when", () => {
    expect(whenSince(local(2026, 12, 9, 3, 0), now)).toBe("today 03:00");
    expect(whenSince(local(2026, 12, 8, 3, 0), now)).toBe("yesterday");
    expect(whenSince(local(2026, 12, 6, 3, 0), now)).toBe("12/06");
  });

  it("writes a whole percentage and nothing for an empty whole", () => {
    expect(pctWhole(97, 100)).toBe("97%");
    expect(pctWhole(1, 3)).toBe("33%");
    expect(pctWhole(0, 0)).toBe("");
  });

  it("names what a blocked run lacked", () => {
    expect(needMissing("account")).toBe("a test account is missing");
    expect(needMissing("custom", " a USB key ")).not.toBe("");
    expect(needMissing("custom")).toBe("");
    expect(needShort("environment")).toBe("Environment");
  });
});

describe("folded", () => {
  it("drops case and accents so a search typed without them still finds", () => {
    expect(folded("Muestra el TÍTULO")).toBe("muestra el titulo");
    expect(folded("sesión")).toContain(folded("sesion"));
  });
});
