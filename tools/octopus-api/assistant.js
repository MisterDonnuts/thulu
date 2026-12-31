
import { t } from "./i18n.js";

export const ASSISTANT_GROUP = "assistant";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });
const isText = (v) => typeof v === "string" && v.trim() !== "";

export function assistantModule({ callApi, ok, enc }) {
  const tools = [
    {
      name: "assistant_send",
      description: t("tools.assistant_send.description"),
      inputSchema: obj({ text: str(t("tools.assistant_send.params.text")) }, ["text"]),
    },
    {
      name: "assistant_history",
      description: t("tools.assistant_history.description"),
      inputSchema: obj({
        limit: { type: "integer", minimum: 1, maximum: 50, description: t("tools.assistant_history.params.limit") },
      }),
    },
    {
      name: "assistant_goals",
      description: t("tools.assistant_goals.description"),
      inputSchema: obj({ status: { ...str(t("tools.assistant_goals.params.status")), enum: ["open", "done", "dropped"] } }),
    },
    {
      name: "assistant_goal_create",
      description: t("tools.assistant_goal_create.description"),
      inputSchema: obj(
        {
          title: str(t("tools.assistant_goal_create.params.title")),
          plan: str(t("tools.assistant_goal_create.params.plan")),
          board_id: str(t("tools.assistant_goal_create.params.board_id")),
        },
        ["title"],
      ),
    },
    {
      name: "assistant_goal_update",
      description: t("tools.assistant_goal_update.description"),
      inputSchema: obj(
        {
          id: str(t("tools.assistant_goal_update.params.id")),
          title: str(t("tools.assistant_goal_create.params.title")),
          plan: str(t("tools.assistant_goal_create.params.plan")),
          board_id: str(t("tools.assistant_goal_create.params.board_id")),
          status: { ...str(t("tools.assistant_goal_update.params.status")), enum: ["open", "done", "dropped"] },
          summary: str(t("tools.assistant_goal_update.params.summary")),
          add_task_ids: {
            type: "array",
            items: { type: "string" },
            description: t("tools.assistant_goal_update.params.add_task_ids"),
          },
        },
        ["id"],
      ),
    },
    {
      name: "assistant_chats",
      description: t("tools.assistant_chats.description"),
      inputSchema: obj({}),
    },
    {
      name: "assistant_notes_get",
      description: t("tools.assistant_notes_get.description"),
      inputSchema: obj({}),
    },
    {
      name: "assistant_notes_set",
      description: t("tools.assistant_notes_set.description"),
      inputSchema: obj({ notes: str(t("tools.assistant_notes_set.params.notes")) }, ["notes"]),
    },
    {
      name: "assistant_wake_at",
      description: t("tools.assistant_wake_at.description"),
      inputSchema: obj(
        {
          in_minutes: { type: "integer", minimum: 5, maximum: 1440, description: t("tools.assistant_wake_at.params.in_minutes") },
          reason: str(t("tools.assistant_wake_at.params.reason")),
        },
        ["in_minutes", "reason"],
      ),
    },
  ].map((tool) => ({ scope: ASSISTANT_GROUP, ...tool }));

  const handlers = {
    assistant_send: async ({ text }) => {
      if (!isText(text)) throw new Error(t("errors.assistant_text_required"));
      return ok(await callApi("POST", "/assistant/messages", { text }));
    },
    assistant_history: async ({ limit }) =>
      ok(await callApi("GET", `/assistant/messages${Number.isInteger(limit) ? `?limit=${limit}` : ""}`)),
    assistant_goals: async ({ status }) =>
      ok(await callApi("GET", `/assistant/goals${isText(status) ? `?status=${enc(status)}` : ""}`)),
    assistant_goal_create: async ({ title, plan, board_id }) =>
      ok(await callApi("POST", "/assistant/goals", { title, plan, board_id })),
    assistant_goal_update: async ({ id, ...patch }) =>
      ok(await callApi("PATCH", `/assistant/goals/${enc(id)}`, patch)),
    assistant_chats: async () => ok(await callApi("GET", "/assistant/chats")),
    assistant_notes_get: async () => ok(await callApi("GET", "/assistant/notes")),
    assistant_notes_set: async ({ notes }) =>
      ok(await callApi("PUT", "/assistant/notes", { notes: typeof notes === "string" ? notes : "" })),
    assistant_wake_at: async ({ in_minutes, reason }) =>
      ok(await callApi("POST", "/assistant/wake-at", {
        in_minutes: Number.isInteger(in_minutes) ? in_minutes : 60,
        reason: typeof reason === "string" ? reason : "",
      })),
  };

  return { tools, handlers };
}
