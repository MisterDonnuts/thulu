// Task and run tools on the ordinary read/write ladder: what a chat needs to see why a task is where
// it is (brief, updates, comments, usage, flags, approvals, pull requests, inbox, transcript, run
// logs) and to steer it (file a stage verdict, cancel a queued run, fork, open the pull requests,
// order subtasks, drop a section).

import { t } from "./i18n.js";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });

// Text a tool returns is cut to its last this-many characters: the end of a log or a transcript is
// what explains where the run stands, and 200 KB would flood the context.
const TEXT_TAIL_CHARS = 60000;
const LOG_TAIL_DEFAULT = 200;
const LOG_TAIL_MAX = 2000;
const TOOL_EVENTS_DEFAULT = 200;

function tailText(text, max = TEXT_TAIL_CHARS) {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  return t("text.text_tail_cut", { shown: max, total: s.length }) + "\n" + s.slice(s.length - max);
}

function tailLines(text, n) {
  const lines = String(text ?? "").split("\n");
  return lines.slice(Math.max(lines.length - n, 0)).join("\n");
}

// Root comments with their replies, as the brief groups them: Thulu's own notes stay out unless
// someone replied to one.
function commentThreads(comments) {
  const slim = (c) => ({
    id: c.id,
    source: c.source,
    author: c.author,
    kind: c.kind,
    created_at: c.created_at,
    body: c.body,
    ...(c.resolved_at ? { resolved_at: c.resolved_at, resolved_by: c.resolved_by } : {}),
  });
  const byRoot = new Map();
  const threads = [];
  for (const c of comments) {
    const root = c.parent_id ? byRoot.get(c.parent_id) : undefined;
    if (root) {
      if (c.source !== "system") root.replies.push(slim(c));
      continue;
    }
    const th = { ...slim(c), replies: [] };
    byRoot.set(c.id, th);
    threads.push(th);
  }
  return threads.filter((th) => th.source !== "system" || th.replies.length > 0);
}

export function taskToolsModule({ callApi, ok, enc }) {
  const tools = [
    {
      scope: "read",
      name: "task_brief",
      description: t("tools.task_brief.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_brief.params.id")),
          thread: str(t("tools.task_brief.params.thread")),
        },
        ["id"],
      ),
    },
    {
      scope: "read",
      name: "task_updates",
      description: t("tools.task_updates.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_updates.params.id")),
          since: str(t("tools.task_updates.params.since")),
        },
        ["id"],
      ),
    },
    {
      scope: "read",
      name: "task_comments",
      description: t("tools.task_comments.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_comments.params.id")),
          thread: str(t("tools.task_comments.params.thread")),
        },
        ["id"],
      ),
    },
    {
      scope: "read",
      name: "task_usage",
      description: t("tools.task_usage.description"),
      inputSchema: obj({ id: str(t("tools.task_usage.params.id")) }, ["id"]),
    },
    {
      scope: "read",
      name: "task_flags",
      description: t("tools.task_flags.description"),
      inputSchema: obj({ id: str(t("tools.task_flags.params.id")) }, ["id"]),
    },
    {
      scope: "read",
      name: "task_approvals",
      description: t("tools.task_approvals.description"),
      inputSchema: obj({ id: str(t("tools.task_approvals.params.id")) }, ["id"]),
    },
    {
      scope: "read",
      name: "task_pull_requests",
      description: t("tools.task_pull_requests.description"),
      inputSchema: obj({ id: str(t("tools.task_pull_requests.params.id")) }, ["id"]),
    },
    {
      scope: "read",
      name: "inbox_list",
      description: t("tools.inbox_list.description"),
      inputSchema: obj({}),
    },
    {
      scope: "read",
      name: "task_transcript",
      description: t("tools.task_transcript.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_transcript.params.id")),
          agent: str(t("tools.task_transcript.params.agent")),
        },
        ["id"],
      ),
    },
    {
      scope: "read",
      name: "run_logs",
      description: t("tools.run_logs.description"),
      inputSchema: obj(
        {
          run_id: str(t("tools.run_logs.params.run_id")),
          tail: { type: "integer", description: t("tools.run_logs.params.tail") },
        },
        ["run_id"],
      ),
    },
    {
      scope: "read",
      name: "run_tool_events",
      description: t("tools.run_tool_events.description"),
      inputSchema: obj(
        {
          run_id: str(t("tools.run_tool_events.params.run_id")),
          limit: { type: "integer", description: t("tools.run_tool_events.params.limit") },
        },
        ["run_id"],
      ),
    },
    {
      scope: "read",
      name: "run_breakdown",
      description: t("tools.run_breakdown.description"),
      inputSchema: obj({ run_id: str(t("tools.run_breakdown.params.run_id")) }, ["run_id"]),
    },
    {
      scope: "write",
      name: "verdict_submit",
      description: t("tools.verdict_submit.description"),
      inputSchema: obj(
        {
          id: str(t("tools.verdict_submit.params.id")),
          verdict: { type: "string", enum: ["continue", "kick_back", "block"], description: t("tools.verdict_submit.params.verdict") },
          kick_back_to: str(t("tools.verdict_submit.params.kick_back_to")),
          return: { type: "string", enum: ["here"], description: t("tools.verdict_submit.params.return") },
          scope: { type: "string", enum: ["grew"], description: t("tools.verdict_submit.params.scope") },
          reason: str(t("tools.verdict_submit.params.reason")),
          headline: str(t("tools.verdict_submit.params.headline")),
          next: str(t("tools.verdict_submit.params.next")),
          delta: { type: "array", items: { type: "string" }, description: t("tools.verdict_submit.params.delta") },
          needs_person: {
            type: "array",
            description: t("tools.verdict_submit.params.needs_person"),
            items: {
              type: "object",
              properties: { ref: { type: "string" }, ask: { type: "string" }, why: { type: "string" } },
              required: ["ask"],
            },
          },
          ask: str(t("tools.verdict_submit.params.ask")),
          body: str(t("tools.verdict_submit.params.body")),
        },
        ["id", "verdict", "body"],
      ),
    },
    {
      scope: "write",
      name: "task_queue_cancel",
      description: t("tools.task_queue_cancel.description"),
      inputSchema: obj({ id: str(t("tools.task_queue_cancel.params.id")) }, ["id"]),
    },
    {
      scope: "write",
      name: "task_fork",
      description: t("tools.task_fork.description"),
      inputSchema: obj({ id: str(t("tools.task_fork.params.id")) }, ["id"]),
    },
    {
      scope: "write",
      name: "task_ensure_pr",
      description: t("tools.task_ensure_pr.description"),
      inputSchema: obj({ id: str(t("tools.task_ensure_pr.params.id")) }, ["id"]),
    },
    {
      scope: "write",
      name: "task_subtasks_order",
      description: t("tools.task_subtasks_order.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_subtasks_order.params.id")),
          ids: { type: "array", items: { type: "string" }, description: t("tools.task_subtasks_order.params.ids") },
        },
        ["id", "ids"],
      ),
    },
    {
      scope: "write",
      name: "task_section_delete",
      description: t("tools.task_section_delete.description"),
      inputSchema: obj(
        {
          id: str(t("tools.task_section_delete.params.id")),
          slug: str(t("tools.task_section_delete.params.slug")),
        },
        ["id", "slug"],
      ),
    },
  ];

  const handlers = {
    task_brief: async ({ id, thread }) => {
      const q = thread ? `?thread=${enc(thread)}` : "";
      return ok(tailText(await callApi("GET", `/tasks/${enc(id)}/brief${q}`, undefined, { rawResponse: true })));
    },
    task_updates: async ({ id, since }) => {
      const q = since ? `?since=${enc(since)}` : "";
      return ok(await callApi("GET", `/tasks/${enc(id)}/updates${q}`));
    },
    task_comments: async ({ id, thread }) => {
      const task = await callApi("GET", `/tasks/${enc(id)}`);
      const threads = commentThreads(task?.comments ?? []);
      if (!thread) return ok({ threads });
      const found = threads.find((th) => th.id === thread);
      if (!found) throw new Error(t("errors.thread_not_found", { thread }));
      return ok(found);
    },
    task_usage: async ({ id }) => ok(await callApi("GET", `/tasks/${enc(id)}/usage`)),
    task_flags: async ({ id }) => ok(await callApi("GET", `/tasks/${enc(id)}/flags`)),
    task_approvals: async ({ id }) => ok(await callApi("GET", `/tasks/${enc(id)}/approvals`)),
    task_pull_requests: async ({ id }) => ok(await callApi("GET", `/tasks/${enc(id)}/pull-requests`)),
    inbox_list: async () => ok(await callApi("GET", "/inbox")),
    task_transcript: async ({ id, agent }) => {
      const q = agent ? `?agent=${enc(agent)}` : "";
      const md = await callApi("GET", `/tasks/${enc(id)}/conversation-transcript${q}`, undefined, { rawResponse: true });
      return ok(tailText(md));
    },
    // A live run's container answers /agents/{id}/logs; once it is gone the daemon keeps the run's
    // log file under /usage/sessions/{id}/logs, so a 404 on the first falls back to the second.
    run_logs: async ({ run_id, tail }) => {
      const n = Math.min(Math.max(Number.isInteger(tail) && tail > 0 ? tail : LOG_TAIL_DEFAULT, 1), LOG_TAIL_MAX);
      let text;
      try {
        text = await callApi("GET", `/agents/${enc(run_id)}/logs?tail=${n}`, undefined, { rawResponse: true });
      } catch (err) {
        if (err?.status !== 404) throw err;
        text = await callApi("GET", `/usage/sessions/${enc(run_id)}/logs`, undefined, { rawResponse: true });
      }
      return ok(tailText(tailLines(text, n)));
    },
    run_tool_events: async ({ run_id, limit }) => {
      const res = await callApi("GET", `/usage/sessions/${enc(run_id)}/tool-events`);
      if (!Array.isArray(res)) return ok(res);
      const list = res;
      const max = Number.isInteger(limit) && limit > 0 ? limit : TOOL_EVENTS_DEFAULT;
      return ok({ total: list.length, events: list.slice(-max) });
    },
    run_breakdown: async ({ run_id }) => ok(await callApi("GET", `/usage/sessions/${enc(run_id)}/breakdown`)),

    // The daemon checks the verdict and answers what is wrong with it; nothing is checked twice here.
    verdict_submit: async ({ id, ...fields }) => {
      const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== ""));
      const res = await callApi("POST", `/tasks/${enc(id)}/verdict`, body);
      return ok({ ...res, note: t("text.verdict_filed_note") });
    },
    task_queue_cancel: async ({ id }) => ok(await callApi("POST", `/tasks/${enc(id)}/queue/cancel`)),
    task_fork: async ({ id }) => ok(await callApi("POST", `/tasks/${enc(id)}/fork`)),
    task_ensure_pr: async ({ id }) => ok(await callApi("POST", `/tasks/${enc(id)}/ensure-pr`)),
    task_subtasks_order: async ({ id, ids }) => {
      if (!Array.isArray(ids) || ids.length === 0) throw new Error(t("errors.subtasks_order_empty"));
      return ok(await callApi("PUT", `/tasks/${enc(id)}/subtasks/order`, { ids }));
    },
    task_section_delete: async ({ id, slug }) =>
      ok(await callApi("DELETE", `/tasks/${enc(id)}/sections/${enc(slug)}`)),
  };

  return { tools, handlers };
}
