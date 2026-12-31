import { t } from "./i18n.js";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });

const RUNS_SHOWN = 3;

export function libraryCaseView(res) {
  const c = res?.case ?? {};
  const steps = Array.isArray(c.take?.steps) ? c.take.steps : [];
  return {
    id: c.id,
    key: c.key,
    title: c.title,
    description: c.description,
    steps: c.steps,
    expected: c.expected,
    priority: c.priority,
    feature_id: c.feature_id,
    status: c.status,
    recorded_steps: steps.map((s) => [s.kind, s.url ?? s.target ?? s.key ?? s.case ?? s.flow ?? ""].join(" ").trim()),
    runs: (c.runs ?? []).slice(0, RUNS_SHOWN).map((r) => ({
      environment_id: r.environment_id,
      status: r.status,
      finished_at: r.finished_at,
    })),
  };
}

export function libraryModule({ callApi, ok, enc }) {
  const tools = [
    {
      scope: "read",
      name: "library_search",
      description: t("tools.library_search.description"),
      inputSchema: obj(
        {
          id: str(t("tools.library_search.params.id")),
          query: str(t("tools.library_search.params.query")),
          feature: str(t("tools.library_search.params.feature")),
          url: str(t("tools.library_search.params.url")),
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        ["id"],
      ),
    },
    {
      scope: "read",
      name: "library_case_get",
      description: t("tools.library_case_get.description"),
      inputSchema: obj({ key: str(t("tools.library_case_get.params.key")) }, ["key"]),
    },
  ];

  const handlers = {
    library_search: async ({ id, query, feature, url, limit }) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries({ q: query, feature, url, limit })) {
        if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
      }
      return ok(await callApi("GET", `/evidence/tasks/${enc(id)}/library/search?${q}`));
    },
    library_case_get: async ({ key }) => ok(libraryCaseView(await callApi("GET", `/evidence/cases/${enc(key)}`))),
  };

  return { tools, handlers };
}
