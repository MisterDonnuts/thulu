import { describe, expect, it, vi } from "vitest";

vi.mock("virtual:octopus-messages", async () => {
  const { loadMessages } = await import("../../../../i18n.vite.mjs");
  return { locale: "es", sourceLocale: "en", locales: ["en", "es"], messages: loadMessages("es") };
});

const { howParts, whereText } = await import("./review");

const env = (id: string, label: string, prod: boolean) =>
  ({ id, label, kind: "project", is_production: prod }) as const;

describe("Cómo entra a la biblioteca in Spanish", () => {
  it("reads as natural Spanish with and without a collection", () => {
    const where = whereText([env("e1", "E2E example", false), env("e2", "E2E prod", true)]);
    const fill = (parts: string[], slots: Record<string, string>) =>
      parts.map((p, i) => (i % 2 ? slots[p] : p)).join("");
    expect(
      fill(howParts(false), {
        feature: "Portada",
        cols: "ninguna colección",
        where: where.offProd,
      }),
    ).toBe("Entra en Portada, no se suma a ninguna colección y corre sólo en E2E example.");
    expect(fill(howParts(true), { feature: "Portada", cols: "Smoke", where: where.withProd })).toBe(
      "Entra en Portada, se suma a Smoke y corre en E2E example y E2E prod.",
    );
  });
});
