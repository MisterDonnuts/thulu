
import { t } from "./i18n.js";

export const CATALOG_GROUP = "catalog";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });
const RESOLUTIONS = ["install", "keep", "update", "replace", "copy", "skip"];

const filePath = (path) => String(path || "prompt.md").split("/").map(encodeURIComponent).join("/");

export function catalogModule({ callApi, ok, enc }) {
  const items = {
    type: "array",
    minItems: 1,
    description: t("tools.workshop_plan.params.items"),
    items: obj({ kind: { type: "string", enum: ["agent", "skill", "flow"] }, name: { type: "string" } }, ["kind", "name"]),
  };
  const choices = {
    items,
    resolutions: {
      type: "object",
      additionalProperties: { type: "string", enum: RESOLUTIONS },
      description: t("tools.workshop_plan.params.resolutions"),
    },
    names: {
      type: "object",
      additionalProperties: { type: "string" },
      description: t("tools.workshop_plan.params.names"),
    },
  };

  const tools = [
    {
      name: "skill_get",
      description: t("tools.skill_get.description"),
      inputSchema: obj({ name: str(t("tools.skill_get.params.name")), path: str(t("tools.skill_get.params.path")) }, ["name"]),
    },
    {
      name: "skill_create",
      description: t("tools.skill_create.description"),
      inputSchema: obj(
        {
          name: str(t("tools.skill_create.params.name")),
          description: str(t("tools.skill_create.params.description")),
          content: str(t("tools.skill_create.params.content")),
        },
        ["name", "description", "content"],
      ),
    },
    {
      name: "skill_write",
      description: t("tools.skill_write.description"),
      inputSchema: obj(
        {
          name: str(t("tools.skill_get.params.name")),
          path: str(t("tools.skill_get.params.path")),
          content: str(t("tools.skill_write.params.content")),
        },
        ["name", "content"],
      ),
    },
    { name: "workshop_list", description: t("tools.workshop_list.description"), inputSchema: obj({}) },
    {
      name: "workshop_plan",
      description: t("tools.workshop_plan.description"),
      inputSchema: obj(choices, ["items"]),
    },
    {
      name: "workshop_install",
      description: t("tools.workshop_install.description"),
      inputSchema: obj(choices, ["items"]),
    },
  ].map((tool) => ({ scope: CATALOG_GROUP, ...tool }));

  const writeFile = (name, path, content) =>
    callApi("PUT", `/skills/${enc(name)}/files/${filePath(path)}`, content, { rawBody: true });
  const pick = ({ items: refs, resolutions, names }) => ({
    items: refs,
    ...(resolutions ? { resolutions } : {}),
    ...(names ? { names } : {}),
  });

  const handlers = {
    skill_get: async ({ name, path }) =>
      ok(await callApi("GET", `/skills/${enc(name)}/files/${filePath(path)}`, null, { rawResponse: true })),
    skill_create: async ({ name, description, content }) => {
      const skill = await callApi("POST", "/skills", { name, description });
      await writeFile(name, "prompt.md", content);
      return ok(skill);
    },
    skill_write: async ({ name, path, content }) => ok(await writeFile(name, path, content)),
    workshop_list: async () => {
      const entries = await callApi("GET", "/workshop");
      return ok(
        (Array.isArray(entries) ? entries : []).map(({ kind, name, description, status, stages, agents, skills, boards, edited }) => ({
          kind, name, description, status, stages, agents, skills, boards, edited,
        })),
      );
    },
    workshop_plan: async (args) => ok(await callApi("POST", "/workshop/plan", pick(args))),
    workshop_install: async (args) => ok(await callApi("POST", "/workshop/apply", pick(args))),
  };

  return { tools, handlers };
}
