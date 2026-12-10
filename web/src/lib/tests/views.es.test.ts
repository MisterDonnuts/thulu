// The views in Spanish: the prototype's texts, word for word.
import { describe, expect, it, vi } from "vitest";

vi.mock("virtual:octopus-messages", async () => {
  const { loadMessages } = await import("../../../i18n.vite.mjs");
  return { locale: "es", sourceLocale: "en", locales: ["en", "es"], messages: loadMessages("es") };
});

const { NOW, casePage, library, librarySummary, tasksSummary, environment } =
  await import("./fixtures.test");
const { metricsHTML, failingPanelHTML, todoPanelHTML } = await import("./tabs/summary");
const { listHTML, selectionBarHTML } = await import("./tabs/library");
const { Selection } = await import("./selection");
const { bandFor, metaLineHTML, originHTML } = await import("./views/case");
const { envsHTML } = await import("./tabs/envs");
const { emptyRunsHTML } = await import("./tabs/runs");

// No DOM here (the catalog loader needs a file URL): tags become spaces, entities are decoded.
const ENT: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
const text = (html: string): string =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENT[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();
const sv = { projectId: "p1", tasksWithTests: 8, now: NOW };

const libView = () => ({
  projectId: "p1",
  data: library(),
  filter: "all" as const,
  q: "",
  sel: new Selection(() => undefined),
  canWrite: true,
  isPerson: true,
  renaming: "",
  now: NOW,
});
const caseView = () => ({
  projectId: "p1",
  data: casePage(),
  envId: "e1",
  canWrite: true,
  running: false,
  now: NOW,
});

describe("Pruebas in Spanish", () => {
  it("Resumen with a library", () => {
    const m = text(metricsHTML(librarySummary(), sv));
    expect(m).toContain("Pasaron, últimos 30 días 97 %");
    expect(m).toContain("Roturas frenadas antes del merge 4 de 5");
    expect(m).toContain("1 llegó a Staging: Smoke del 28/11.");
    const lib = librarySummary();
    const quiet = (stopped: number) =>
      text(
        metricsHTML(
          {
            ...lib,
            library: lib.library && {
              ...lib.library,
              breaks: { stopped, escaped: 0, escaped_last: null },
            },
          },
          sv,
        ),
      );
    expect(quiet(0)).toContain("Todavía no hay roturas que contar.");
    expect(quiet(1)).toContain("1 de 1 Ninguna llegó a Staging o Production.");
    expect(m).toContain("Falta Downloads.");
    const fail = text(failingPanelHTML(librarySummary(), sv));
    expect(fail).toContain("No pasan ahora");
    expect(fail).toContain("bloqueado desde ayer: falta una cuenta de prueba");
    const todo = text(todoPanelHTML(librarySummary(), sv));
    expect(todo).toContain("Para hacer");
    expect(todo).toContain("Downloads no tiene casos");
    expect(todo).toContain("4 candidatos esperan revisión");
  });

  it("Resumen before a library", () => {
    const m = text(metricsHTML(tasksSummary(), sv));
    expect(m).toContain("Pasaron con video 55 de 105");
    expect(m).toContain("Rondas que encontraron fallas 5 de 19");
    expect(m).toContain("Bloqueos, por lo que faltó 26");
  });

  it("Biblioteca", () => {
    const list = text(listHTML(libView()));
    expect(list).toContain("1 de 2 pasan");
    expect(list).toContain("Ningún caso prueba Downloads todavía.");
    expect(text(selectionBarHTML(3, true))).toBe(
      "3 casos elegidos Colecciones Correr ahora Cancelar",
    );
  });

  it("case page", () => {
    const v = caseView();
    const b = bandFor(v);
    expect(b.title).toBe("Falló hoy 03:00 en la colección Nightly");
    expect(b.metaParts).toEqual(["Staging", "48 s", "1 de 2 chequeos"]);
    expect(text(b.bodyHTML ?? "")).toContain(
      "Falló el chequeo del paso 2: «The session is kept for 4242».",
    );
    expect(text(metaLineHTML(v))).toContain("Corre en Staging y Production");
    expect(text(originHTML(v))).toBe(
      "Nació en SHOP-3039 (TC-4) aprobado el 02/12 grabado con el agente el 02/12",
    );
  });

  it("Entornos y cuentas, Corridas", () => {
    const e = text(
      envsHTML({
        envs: [environment()],
        accounts: { requests: [], credentials_url: "/credentials/" },
        canWrite: true,
        canAdmin: false,
      }),
    );
    expect(e).toContain("dev.web-app.example.com URL cargada");
    expect(e).toContain("Viven en Credenciales");
    expect(text(emptyRunsHTML({ total: 70, with_video: 24, tasks: 5 }))).toContain(
      "Las pruebas de hoy corren dentro de las tareas: 70 corridas en 5 tareas, 24 con video.",
    );
  });
});
