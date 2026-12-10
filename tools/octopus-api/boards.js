// Board administration: boards, their columns, task types and automations. Every tool here sits in
// the `boards` group, outside the read/write ladder: no scope grants it, a grant names the group
// (octopus-api@write+boards) or the tool. Reshaping a flow changes what every task on it does
// next, so it is granted on purpose, never by riding on `write`.

import { t } from "./i18n.js";

export const BOARDS_GROUP = "boards";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
const strList = (description) => ({ type: "array", items: { type: "string" }, description });

// Every property a column has (types.StageInfo), described once for column_create and
// column_update. The daemon validates the combination; these say what each one does.
function columnFields() {
  return {
    label: str(t("column_fields.label")),
    color: str(t("column_fields.color")),
    initial: bool(t("column_fields.initial")),
    terminal: bool(t("column_fields.terminal")),
    auto_advance: bool(t("column_fields.auto_advance")),
    default_agent: str(t("column_fields.default_agent")),
    required_approvals: {
      type: "array",
      description: t("column_fields.required_approvals"),
      items: obj(
        {
          key: str(t("column_fields.approval_key")),
          label: str(t("column_fields.approval_label")),
          task_types: strList(t("column_fields.approval_task_types")),
          reset_on_change: bool(t("column_fields.approval_reset_on_change")),
          required_checks: bool(t("column_fields.approval_required_checks")),
        },
        ["key", "label"],
      ),
    },
    on_changes_requested: {
      type: "string",
      enum: ["resume", "kick_back", "stay"],
      description: t("column_fields.on_changes_requested"),
    },
    changes_kick_back_to: str(t("column_fields.changes_kick_back_to")),
    agent_verdict: bool(t("column_fields.agent_verdict")),
    push_branch: bool(t("column_fields.push_branch")),
    open_pr: bool(t("column_fields.open_pr")),
    pr_draft: bool(t("column_fields.pr_draft")),
    pr_ready: bool(t("column_fields.pr_ready")),
    merge_target: bool(t("column_fields.merge_target")),
    release_resources: bool(t("column_fields.release_resources")),
    lock_tests: bool(t("column_fields.lock_tests")),
    ingest_flags: bool(t("column_fields.ingest_flags")),
    blocked_by_flags: bool(t("column_fields.blocked_by_flags")),
    skip_unless: strList(t("column_fields.skip_unless")),
    no_skip: bool(t("column_fields.no_skip")),
    recheck: bool(t("column_fields.recheck")),
    brief_view: { type: "string", enum: ["core", ""], description: t("column_fields.brief_view") },
    return_max_lines: {
      type: "integer",
      minimum: 0,
      maximum: 2000,
      description: t("column_fields.return_max_lines"),
    },
    wip_group: { type: "string", enum: ["work", "review", ""], description: t("column_fields.wip_group") },
  };
}

const COLUMN_FIELD_NAMES = Object.keys(columnFields());

function pick(src, names) {
  const out = {};
  for (const k of names) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

function query(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function boardsModule({ callApi, ok, enc }) {
  const stagesPath = (boardID, suffix = "") => `/stages${suffix}?board=${enc(boardID)}`;

  const tools = [
    {
      name: "board_get",
      description: t("tools.board_get.description"),
      inputSchema: obj({ board_id: str(t("tools.board_get.params.board_id")) }, ["board_id"]),
    },
    {
      name: "board_create",
      description: t("tools.board_create.description"),
      inputSchema: obj(
        {
          id: str(t("tools.board_create.params.id")),
          label: str(t("tools.board_create.params.label")),
          description: str(t("tools.board_create.params.description")),
          clone_from: str(t("tools.board_create.params.clone_from")),
          stages: {
            type: "array",
            description: t("tools.board_create.params.stages"),
            items: obj({ id: str(t("column_fields.id")), ...columnFields() }, ["id", "label"]),
          },
          default: bool(t("tools.board_create.params.default")),
          max_kick_backs: { type: "integer", description: t("tools.board_create.params.max_kick_backs") },
        },
        ["id", "label"],
      ),
    },
    {
      name: "board_update",
      description: t("tools.board_update.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.board_update.params.board_id")),
          label: str(t("tools.board_update.params.label")),
          description: str(t("tools.board_update.params.description")),
          default: bool(t("tools.board_update.params.default")),
          max_kick_backs: { type: "integer", description: t("tools.board_update.params.max_kick_backs") },
        },
        ["board_id"],
      ),
    },
    {
      name: "board_delete",
      description: t("tools.board_delete.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.board_delete.params.board_id")),
          move_to: str(t("tools.board_delete.params.move_to")),
          stage: str(t("tools.board_delete.params.stage")),
        },
        ["board_id"],
      ),
    },
    {
      name: "column_create",
      description: t("tools.column_create.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.column_create.params.board_id")),
          column: {
            ...obj({ id: str(t("column_fields.id")), ...columnFields() }, ["id", "label"]),
            description: t("tools.column_create.params.column"),
          },
          index: { type: "integer", description: t("tools.column_create.params.index") },
        },
        ["board_id", "column"],
      ),
    },
    {
      name: "column_update",
      description: t("tools.column_update.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.column_update.params.board_id")),
          column_id: str(t("tools.column_update.params.column_id")),
          ...columnFields(),
        },
        ["board_id", "column_id"],
      ),
    },
    {
      name: "columns_reorder",
      description: t("tools.columns_reorder.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.columns_reorder.params.board_id")),
          ids: strList(t("tools.columns_reorder.params.ids")),
        },
        ["board_id", "ids"],
      ),
    },
    {
      name: "column_delete",
      description: t("tools.column_delete.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.column_delete.params.board_id")),
          column_id: str(t("tools.column_delete.params.column_id")),
          move_to: str(t("tools.column_delete.params.move_to")),
        },
        ["board_id", "column_id"],
      ),
    },
    {
      name: "board_types_get",
      description: t("tools.board_types_get.description"),
      inputSchema: obj({ board_id: str(t("tools.board_types_get.params.board_id")) }, ["board_id"]),
    },
    {
      name: "board_types_set",
      description: t("tools.board_types_set.description"),
      inputSchema: obj(
        {
          board_id: str(t("tools.board_types_set.params.board_id")),
          types: {
            type: "array",
            description: t("tools.board_types_set.params.types"),
            items: obj(
              {
                id: str(t("tools.board_types_set.params.type_id")),
                label: str(t("tools.board_types_set.params.type_label")),
                icon: str(t("tools.board_types_set.params.type_icon")),
                color: str(t("tools.board_types_set.params.type_color")),
                default: bool(t("tools.board_types_set.params.type_default")),
                skips: strList(t("tools.board_types_set.params.type_skips")),
                agents: {
                  type: "object",
                  additionalProperties: { type: "string" },
                  description: t("tools.board_types_set.params.type_agents"),
                },
              },
              ["id", "label"],
            ),
          },
          move_to: str(t("tools.board_types_set.params.move_to")),
          move_to_stage: str(t("tools.board_types_set.params.move_to_stage")),
        },
        ["board_id", "types"],
      ),
    },
    {
      name: "task_type_icons",
      description: t("tools.task_type_icons.description"),
      inputSchema: obj({}),
    },
    {
      name: "automation_list",
      description: t("tools.automation_list.description"),
      inputSchema: obj({}),
    },
    {
      name: "automation_get",
      description: t("tools.automation_get.description"),
      inputSchema: obj({ automation_id: str(t("tools.automation_get.params.automation_id")) }, ["automation_id"]),
    },
    {
      name: "automation_validate",
      description: t("tools.automation_validate.description"),
      inputSchema: obj({ spec: str(t("tools.automation_validate.params.spec")) }, ["spec"]),
    },
    {
      name: "automation_create",
      description: t("tools.automation_create.description"),
      inputSchema: obj(
        {
          spec: str(t("tools.automation_create.params.spec")),
          enabled: bool(t("tools.automation_create.params.enabled")),
        },
        ["spec"],
      ),
    },
    {
      name: "automation_update",
      description: t("tools.automation_update.description"),
      inputSchema: obj(
        {
          automation_id: str(t("tools.automation_update.params.automation_id")),
          spec: str(t("tools.automation_update.params.spec")),
          enabled: bool(t("tools.automation_update.params.enabled")),
        },
        ["automation_id", "spec"],
      ),
    },
    {
      name: "automation_set_enabled",
      description: t("tools.automation_set_enabled.description"),
      inputSchema: obj(
        {
          automation_id: str(t("tools.automation_set_enabled.params.automation_id")),
          enabled: bool(t("tools.automation_set_enabled.params.enabled")),
        },
        ["automation_id", "enabled"],
      ),
    },
    {
      name: "automation_delete",
      description: t("tools.automation_delete.description"),
      inputSchema: obj(
        { automation_id: str(t("tools.automation_delete.params.automation_id")) },
        ["automation_id"],
      ),
    },
    {
      name: "automation_run",
      description: t("tools.automation_run.description"),
      inputSchema: obj(
        {
          automation_id: str(t("tools.automation_run.params.automation_id")),
          payload: {
            type: "object",
            additionalProperties: true,
            description: t("tools.automation_run.params.payload"),
          },
        },
        ["automation_id"],
      ),
    },
    {
      name: "automation_runs",
      description: t("tools.automation_runs.description"),
      inputSchema: obj(
        {
          automation_id: str(t("tools.automation_runs.params.automation_id")),
          limit: { type: "integer", description: t("tools.automation_runs.params.limit") },
        },
        ["automation_id"],
      ),
    },
    {
      name: "automation_run_get",
      description: t("tools.automation_run_get.description"),
      inputSchema: obj(
        {
          automation_id: str(t("tools.automation_run_get.params.automation_id")),
          run_id: str(t("tools.automation_run_get.params.run_id")),
        },
        ["automation_id", "run_id"],
      ),
    },
    {
      name: "automation_run_cancel",
      description: t("tools.automation_run_cancel.description"),
      inputSchema: obj(
        {
          automation_id: str(t("tools.automation_run_cancel.params.automation_id")),
          run_id: str(t("tools.automation_run_cancel.params.run_id")),
        },
        ["automation_id", "run_id"],
      ),
    },
  ].map((tool) => ({ scope: BOARDS_GROUP, ...tool }));

  async function findBoard(boardID) {
    const res = await callApi("GET", "/boards");
    const boards = res?.boards ?? [];
    const found = boards.find((b) => b.id === boardID);
    if (!found) {
      throw new Error(
        t("errors.unknown_board", { board: boardID, boards: boards.map((b) => b.id).join(", ") || t("labels.none") }),
      );
    }
    return { board: found, isDefault: res?.default === boardID };
  }

  const handlers = {
    board_get: async ({ board_id }) => {
      const { board, isDefault } = await findBoard(board_id);
      const [columns, types] = await Promise.all([
        callApi("GET", `/boards/${enc(board_id)}/stages`),
        callApi("GET", `/boards/${enc(board_id)}/types`),
      ]);
      return ok({
        board: { ...board, is_default: isDefault },
        columns: Array.isArray(columns) ? columns : [],
        task_types: types?.task_types ?? [],
        untyped_tasks: types?.untyped ?? 0,
      });
    },
    board_create: async (a) =>
      ok(await callApi("POST", "/boards", pick(a, ["id", "label", "description", "clone_from", "stages", "default", "max_kick_backs"]))),
    board_update: async (a) =>
      ok(await callApi("PATCH", `/boards/${enc(a.board_id)}`, pick(a, ["label", "description", "default", "max_kick_backs"]))),
    board_delete: async ({ board_id, move_to, stage }) =>
      ok(await callApi("DELETE", `/boards/${enc(board_id)}${query({ move_to: move_to || undefined, stage: stage || undefined })}`)),

    column_create: async ({ board_id, column, index }) => {
      const body = { ...(column ?? {}) };
      if (Number.isInteger(index)) body.index = index;
      return ok(await callApi("POST", stagesPath(board_id), body));
    },
    column_update: async (a) => {
      const patch = pick(a, COLUMN_FIELD_NAMES);
      if (Object.keys(patch).length === 0) throw new Error(t("errors.column_update_empty"));
      return ok(await callApi("PATCH", stagesPath(a.board_id, `/${enc(a.column_id)}`), patch));
    },
    columns_reorder: async ({ board_id, ids }) => {
      if (!Array.isArray(ids) || ids.length === 0) throw new Error(t("errors.columns_reorder_empty"));
      return ok(await callApi("PUT", stagesPath(board_id, "/order"), { ids }));
    },
    column_delete: async ({ board_id, column_id, move_to }) => {
      const path = stagesPath(board_id, `/${enc(column_id)}`) + (move_to ? `&move_to=${enc(move_to)}` : "");
      return ok(await callApi("DELETE", path));
    },

    board_types_get: async ({ board_id }) => ok(await callApi("GET", `/boards/${enc(board_id)}/types`)),
    board_types_set: async ({ board_id, types, move_to, move_to_stage }) => {
      if (!Array.isArray(types)) throw new Error(t("errors.types_not_array"));
      // move_to is sent even when empty: "" re-types the removed type's tasks as untyped.
      const q = new URLSearchParams();
      if (move_to !== undefined && move_to !== null) q.set("move_to", move_to);
      if (move_to_stage) q.set("move_to_stage", move_to_stage);
      const suffix = q.toString() ? `?${q}` : "";
      return ok(await callApi("PUT", `/boards/${enc(board_id)}/types${suffix}`, { types }));
    },
    task_type_icons: async () => ok(await callApi("GET", "/task-types/icons")),

    automation_list: async () => ok(await callApi("GET", "/automations")),
    automation_get: async ({ automation_id }) => ok(await callApi("GET", `/automations/${enc(automation_id)}`)),
    automation_validate: async ({ spec }) => ok(await callApi("POST", "/automations/validate", { spec })),
    automation_create: async ({ spec, enabled }) =>
      ok(await callApi("POST", "/automations", { spec, ...(typeof enabled === "boolean" ? { enabled } : {}) })),
    automation_update: async ({ automation_id, spec, enabled }) =>
      ok(await callApi("PUT", `/automations/${enc(automation_id)}`, {
        spec,
        ...(typeof enabled === "boolean" ? { enabled } : {}),
      })),
    automation_set_enabled: async ({ automation_id, enabled }) => {
      if (typeof enabled !== "boolean") throw new Error(t("errors.enabled_not_boolean"));
      return ok(await callApi("PUT", `/automations/${enc(automation_id)}/enabled`, { enabled }));
    },
    automation_delete: async ({ automation_id }) => ok(await callApi("DELETE", `/automations/${enc(automation_id)}`)),
    automation_run: async ({ automation_id, payload }) =>
      ok(await callApi("POST", `/automations/${enc(automation_id)}/run`, payload ? { payload } : {})),
    automation_runs: async ({ automation_id, limit }) =>
      ok(await callApi("GET", `/automations/${enc(automation_id)}/runs${query({ limit: Number.isInteger(limit) ? limit : undefined })}`)),
    automation_run_get: async ({ automation_id, run_id }) =>
      ok(await callApi("GET", `/automations/${enc(automation_id)}/runs/${enc(run_id)}`)),
    automation_run_cancel: async ({ automation_id, run_id }) =>
      ok(await callApi("POST", `/automations/${enc(automation_id)}/runs/${enc(run_id)}/cancel`)),
  };

  return { tools, handlers };
}
