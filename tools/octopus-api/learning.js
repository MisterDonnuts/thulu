import { t } from "./i18n.js";
import { DECISIONS_GROUP } from "./decisions.js";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });

export const MARK_KINDS = ["procedure", "fact", "pitfall"];
export const MARK_SCOPES = ["project", "general"];

export function learningModule({ callApi, ok, enc, sessionTaskID }) {
  const tools = [
    {
      scope: "read",
      name: "project_rules_get",
      description: t("tools.project_rules_get.description"),
      inputSchema: obj({ project_id: str(t("tools.project_rules_get.params.project_id")) }),
    },
    {
      scope: "read",
      name: "project_docs_list",
      description: t("tools.project_docs_list.description"),
      inputSchema: obj({ project_id: str(t("tools.project_docs_list.params.project_id")) }),
    },
    {
      scope: "read",
      name: "project_doc_get",
      description: t("tools.project_doc_get.description"),
      inputSchema: obj(
        {
          project_id: str(t("tools.project_doc_get.params.project_id")),
          name: str(t("tools.project_doc_get.params.name")),
        },
        ["project_id", "name"],
      ),
    },
    {
      scope: "write",
      name: "learning_mark",
      description: t("tools.learning_mark.description"),
      inputSchema: obj(
        {
          kind: { type: "string", enum: MARK_KINDS, description: t("tools.learning_mark.params.kind") },
          summary: str(t("tools.learning_mark.params.summary")),
          why_useful: str(t("tools.learning_mark.params.why_useful")),
          scope: { type: "string", enum: MARK_SCOPES, description: t("tools.learning_mark.params.scope") },
          evidence: { type: "array", items: { type: "string" }, description: t("tools.learning_mark.params.evidence") },
        },
        ["kind", "summary", "why_useful", "scope"],
      ),
    },
    {
      scope: "read",
      name: "learning_proposals_list",
      description: t("tools.learning_proposals_list.description"),
      inputSchema: obj({
        status: {
          type: "string",
          enum: ["pending", "approved", "rejected", "expired"],
          description: t("tools.learning_proposals_list.params.status"),
        },
      }),
    },
    {
      scope: DECISIONS_GROUP,
      name: "learning_proposal_approve",
      description: t("tools.learning_proposal_approve.description"),
      inputSchema: obj(
        {
          id: str(t("tools.learning_proposal_approve.params.id")),
          text: str(t("tools.learning_proposal_approve.params.text")),
        },
        ["id"],
      ),
    },
    {
      scope: DECISIONS_GROUP,
      name: "learning_proposal_reject",
      description: t("tools.learning_proposal_reject.description"),
      inputSchema: obj(
        {
          id: str(t("tools.learning_proposal_reject.params.id")),
          reason: str(t("tools.learning_proposal_reject.params.reason")),
        },
        ["id", "reason"],
      ),
    },
  ];

  const isText = (v) => typeof v === "string" && v.trim() !== "";

  const projectsOf = async (projectID, ctx, tool) => {
    if (isText(projectID)) return [projectID.trim()];
    const task = await callApi("GET", `/tasks/${enc(sessionTaskID(ctx, tool))}`);
    return Array.isArray(task?.project_ids) ? task.project_ids : [];
  };
  const knowledgeOf = (id) => callApi("GET", `/projects/${enc(id)}/knowledge`).then((k) => ({ project_id: id, ...k }));

  const handlers = {
    project_rules_get: async ({ project_id }, ctx) => {
      const ids = await projectsOf(project_id, ctx, "project_rules_get");
      const all = await Promise.all(ids.map(knowledgeOf));
      return ok(all.map((k) => ({ project_id: k.project_id, rules: k.rules ?? "" })));
    },
    project_docs_list: async ({ project_id }, ctx) => {
      const ids = await projectsOf(project_id, ctx, "project_docs_list");
      const all = await Promise.all(ids.map(knowledgeOf));
      return ok(all.map((k) => ({
        project_id: k.project_id,
        docs: (k.docs ?? []).map((d) => ({ name: d.name, skill: `project-${k.slug}-${d.name}`, description: d.description })),
      })));
    },
    project_doc_get: async ({ project_id, name }) =>
      ok(await callApi("GET", `/projects/${enc(project_id)}/knowledge/docs/${enc(name)}`)),
    learning_mark: async ({ kind, summary, why_useful, scope, evidence }, ctx) => {
      const taskID = sessionTaskID(ctx, "learning_mark");
      const res = await callApi("POST", `/tasks/${enc(taskID)}/learning/marks`, {
        kind,
        summary,
        why_useful,
        scope,
        evidence: Array.isArray(evidence) ? evidence.filter(isText) : [],
      });
      return ok({ ...res, note: t("text.learning_mark_noted") });
    },
    learning_proposals_list: async ({ status }) =>
      ok(await callApi("GET", `/learning/proposals${isText(status) ? `?status=${enc(status)}` : ""}`)),
    learning_proposal_approve: async ({ id, text }) =>
      ok(await callApi("POST", `/learning/proposals/${enc(id)}/approve`, isText(text) ? { text } : {})),
    learning_proposal_reject: async ({ id, reason }) => {
      if (!isText(reason)) throw new Error(t("errors.learning_reason_required"));
      return ok(await callApi("POST", `/learning/proposals/${enc(id)}/reject`, { reason: reason.trim() }));
    },
  };

  return { tools, handlers };
}
