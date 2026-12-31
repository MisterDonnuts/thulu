import { t } from "./i18n.js";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });

const ID = str(t("tools.map_overview.params.id"));
const ENVIRONMENT = str(t("tools.map_overview.params.environment"));
const ACCOUNT = str(t("tools.map_overview.params.account"));

const query = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
};

export function mapModule({ callApi, ok, enc }) {
  const tools = [
    {
      scope: "read",
      name: "map_overview",
      description: t("tools.map_overview.description"),
      inputSchema: obj({ id: ID, environment: ENVIRONMENT, account: ACCOUNT }, ["id"]),
    },
    {
      scope: "read",
      name: "map_screen",
      description: t("tools.map_screen.description"),
      inputSchema: obj(
        { id: ID, path: str(t("tools.map_screen.params.path")), environment: ENVIRONMENT, account: ACCOUNT },
        ["id", "path"],
      ),
    },
    {
      scope: "read",
      name: "map_route",
      description: t("tools.map_route.description"),
      inputSchema: obj(
        { id: ID, from: str(t("tools.map_route.params.from")), to: str(t("tools.map_route.params.to")) },
        ["id", "from", "to"],
      ),
    },
    {
      scope: "read",
      name: "map_coverage",
      description: t("tools.map_coverage.description"),
      inputSchema: obj({ id: ID, environment: ENVIRONMENT, account: ACCOUNT }, ["id"]),
    },
  ];

  const base = (id) => `/evidence/tasks/${enc(id)}/map`;
  const handlers = {
    map_overview: async ({ id, environment, account }) =>
      ok(await callApi("GET", `${base(id)}${query({ environment, account })}`)),
    map_screen: async ({ id, path, environment, account }) =>
      ok(await callApi("GET", `${base(id)}/screen${query({ path, environment, account })}`)),
    map_route: async ({ id, from, to }) => ok(await callApi("GET", `${base(id)}/route${query({ from, to })}`)),
    map_coverage: async ({ id, environment, account }) =>
      ok(await callApi("GET", `${base(id)}/coverage${query({ environment, account })}`)),
  };

  return { tools, handlers };
}
