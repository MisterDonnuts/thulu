import { t } from "../../i18n";

export interface Film {
  index: number;
  total: number;
  label: string;
  at: number | null;
  results: Record<number, boolean>;
  waiting: boolean;
  ended: boolean;
}

const fresh = (total = 0): Film => ({
  index: 0,
  total,
  label: "",
  at: null,
  results: {},
  waiting: false,
  ended: false,
});

const atOf = (v: unknown): number | null => (typeof v === "number" && v >= 0 ? v : null);

function resultsOf(v: unknown): Record<number, boolean> {
  const out: Record<number, boolean> = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, ok] of Object.entries(v as Record<string, unknown>)) {
    const at = Number(k);
    if (Number.isInteger(at) && at >= 0 && typeof ok === "boolean") out[at] = ok;
  }
  return out;
}

export function reduceFilm(film: Film | null, event: string, data: unknown): Film | null {
  const d = (data ?? {}) as {
    state?: string;
    index?: number;
    total?: number;
    label?: string;
    at?: unknown;
    ok?: unknown;
    results?: unknown;
  };
  if (event === "film") {
    if (d.state === "started") return fresh(d.total ?? 0);
    return film ? { ...film, ended: true, waiting: false } : null;
  }
  const f = film ?? fresh();
  switch (event) {
    case "film_step":
      return {
        ...f,
        index: d.index ?? 0,
        total: d.total ?? f.total,
        label: d.label ?? "",
        at: atOf(d.at),
        waiting: false,
      };
    case "film_result": {
      const results = { ...f.results, ...resultsOf(d.results) };
      const at = atOf(d.at);
      if (at !== null && typeof d.ok === "boolean") results[at] = d.ok;
      return { ...f, results, waiting: false };
    }
    case "film_waiting":
      return atOf(d.at) === f.at ? { ...f, waiting: true } : f;
    default:
      return f;
  }
}

export function filmMark(film: Film, at: number): "ok" | "bad" | "now" | "todo" {
  if (at in film.results) return film.results[at] ? "ok" : "bad";
  if (film.at === null) return "todo";
  if (at === film.at) return film.ended ? "todo" : "now";
  return at < film.at ? "ok" : "todo";
}

export function filmText(what: string, film: Film): string {
  if (!film.index) return what;
  const args = { what, n: film.index, total: film.total, step: film.label };
  return film.waiting ? t("tests.new.bar.film_waiting", args) : t("tests.new.bar.film_step", args);
}
