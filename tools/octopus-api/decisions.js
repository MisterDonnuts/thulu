// A person's decisions on a task: approvals, questions, flags, comment threads, the merge, the
// acceptance criteria and test-case waivers. Every tool here sits in the `decisions` group, outside
// the read/write ladder: a grant names the group (octopus-api@write+decisions) or the tool.
// The daemon refuses these routes to an agent run; a chat acting for a person reaches them, and the
// daemon may hold the call until that person confirms it in the chat.

import { t } from "./i18n.js";

export const DECISIONS_GROUP = "decisions";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });

export function decisionsModule({ callApi, ok, enc }) {
  const taskPath = (id, rest) => `/tasks/${enc(id)}${rest}`;

  const tools = [
    {
      name: "task_approval_decide",
      description: t("tools.task_approval_decide.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_approval_decide.params.id")),
          approval_id: str(t("tools.task_approval_decide.params.approval_id")),
          decision: {
            type: "string",
            enum: ["approved", "changes_requested", "waived"],
            description: t("tools.task_approval_decide.params.decision"),
          },
          note: str(t("tools.task_approval_decide.params.note")),
        },
        ["id", "approval_id", "decision"],
      ),
    },
    {
      name: "task_question_answer",
      description: t("tools.task_question_answer.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_question_answer.params.id")),
          question_id: str(t("tools.task_question_answer.params.question_id")),
          answers: {
            type: "array",
            description: t("tools.task_question_answer.params.answers"),
            items: obj(
              {
                question_index: { type: "integer", description: t("tools.task_question_answer.params.question_index") },
                selected: {
                  type: "array",
                  items: { type: "string" },
                  description: t("tools.task_question_answer.params.selected"),
                },
                other: str(t("tools.task_question_answer.params.other")),
              },
              ["question_index"],
            ),
          },
          note: str(t("tools.task_question_answer.params.note")),
        },
        ["id", "question_id", "answers"],
      ),
    },
    {
      name: "task_question_cancel",
      description: t("tools.task_question_cancel.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_question_cancel.params.id")),
          question_id: str(t("tools.task_question_cancel.params.question_id")),
        },
        ["id", "question_id"],
      ),
    },
    {
      name: "task_flag_decide",
      description: t("tools.task_flag_decide.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_flag_decide.params.id")),
          flag_id: str(t("tools.task_flag_decide.params.flag_id")),
          status: {
            type: "string",
            enum: ["approved", "rejected", "pending"],
            description: t("tools.task_flag_decide.params.status"),
          },
          note: str(t("tools.task_flag_decide.params.note")),
        },
        ["id", "flag_id", "status"],
      ),
    },
    {
      name: "task_thread_apply",
      description: t("tools.task_thread_apply.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_thread_apply.params.id")),
          thread_id: str(t("tools.task_thread_apply.params.thread_id")),
          note: str(t("tools.task_thread_apply.params.note")),
        },
        ["id", "thread_id"],
      ),
    },
    {
      name: "task_thread_resolve",
      description: t("tools.task_thread_resolve.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_thread_resolve.params.id")),
          thread_id: str(t("tools.task_thread_resolve.params.thread_id")),
          resolved: { type: "boolean", description: t("tools.task_thread_resolve.params.resolved") },
        },
        ["id", "thread_id"],
      ),
    },
    {
      name: "task_merge",
      description: t("tools.task_merge.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_merge.params.id")),
          project_id: str(t("tools.task_merge.params.project_id")),
          target: str(t("tools.task_merge.params.target")),
        },
        ["id"],
      ),
    },
    {
      name: "task_criteria_approve",
      description: t("tools.task_criteria_approve.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_criteria_approve.params.id")),
          keys: {
            type: "array",
            items: { type: "string" },
            description: t("tools.task_criteria_approve.params.keys"),
          },
        },
        ["id"],
      ),
    },
    {
      name: "task_test_cases_waive",
      description: t("tools.task_test_cases_waive.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_test_cases_waive.params.id")),
          cases: {
            type: "array",
            items: { type: "string" },
            description: t("tools.task_test_cases_waive.params.cases"),
          },
          reason: str(t("tools.task_test_cases_waive.params.reason")),
        },
        ["id", "cases", "reason"],
      ),
    },
  ].map((tool) => ({ scope: DECISIONS_GROUP, ...tool }));

  const isText = (v) => typeof v === "string" && v.trim() !== "";

  const handlers = {
    // The note is required for anything but approved; refusing here names the fix before the trip.
    task_approval_decide: async ({ id, approval_id, decision, note }) => {
      if (decision !== "approved" && !isText(note)) {
        throw new Error(t("errors.decision_note_required", { decision: String(decision) }));
      }
      return ok(await callApi("POST", taskPath(id, `/approvals/${enc(approval_id)}/decide`), {
        decision,
        ...(isText(note) ? { note: note.trim() } : {}),
      }));
    },
    task_question_answer: async ({ id, question_id, answers, note }) => {
      if (!Array.isArray(answers) || answers.length === 0) throw new Error(t("errors.answers_empty"));
      const body = {
        answers: answers.map((x) => ({
          question_index: Number.isInteger(x?.question_index) ? x.question_index : 0,
          selected: Array.isArray(x?.selected) ? x.selected : [],
          other: typeof x?.other === "string" ? x.other : "",
        })),
        note: typeof note === "string" ? note : "",
      };
      return ok(await callApi("POST", taskPath(id, `/questions/${enc(question_id)}/answer`), body));
    },
    task_question_cancel: async ({ id, question_id }) =>
      ok(await callApi("POST", taskPath(id, `/questions/${enc(question_id)}/cancel`))),
    task_flag_decide: async ({ id, flag_id, status, note }) =>
      ok(await callApi("PATCH", taskPath(id, `/flags/${enc(flag_id)}`), {
        status,
        ...(isText(note) ? { resolved_note: note.trim() } : {}),
      })),
    task_thread_apply: async ({ id, thread_id, note }) =>
      ok(await callApi("POST", taskPath(id, `/threads/${enc(thread_id)}/apply`), isText(note) ? { note } : {})),
    task_thread_resolve: async ({ id, thread_id, resolved }) =>
      ok(await callApi("POST", taskPath(id, `/threads/${enc(thread_id)}/resolve`), {
        resolved: typeof resolved === "boolean" ? resolved : true,
      })),
    task_merge: async ({ id, project_id, target }) =>
      ok(await callApi("POST", taskPath(id, "/merge"), {
        ...(isText(project_id) ? { project_id } : {}),
        ...(isText(target) ? { target } : {}),
      })),
    task_criteria_approve: async ({ id, keys }) =>
      ok(await callApi("POST", taskPath(id, "/criteria/approve"), Array.isArray(keys) && keys.length ? { keys } : {})),
    task_test_cases_waive: async ({ id, cases, reason }) => {
      if (!Array.isArray(cases) || cases.length === 0) throw new Error(t("errors.waive_cases_empty"));
      if (!isText(reason)) throw new Error(t("errors.waive_reason_required"));
      return ok(await callApi("POST", taskPath(id, "/test-cases/waive"), { cases, reason: reason.trim() }));
    },
  };

  return { tools, handlers };
}
