# octopus-api: MCP wrapper over Thulu's REST API

MCP service that exposes the daemon's API as tools. Any agent whose stage wires
it uses it: to ask questions, request approvals, comment, write sections and
test cases, split work into subtasks, and also to create and modify tasks,
agents and projects from a chat.

It has no `skill.md`: what the agent needs to know to use it is taught by the
system skills with `mcp: octopus-api` (`octopus-task-workflow`,
`octopus-refinement`, `octopus-observability`, `octopus-test-cases`), which
travel on their own to every run that has it wired.

## Scopes

- `read`: list/read tasks, agents, projects, catalog
- `write` ⊃ read: create/patch/delete tasks, agents and projects, write agent
  type prompts and settings

Four named groups sit outside that ladder, `boards`, `decisions`,
`assistant` and `catalog` (next section). No scope grants them.

## Groups: boards, decisions, assistant and catalog

A grant can name a group inside the tool list and gets every tool of it, on
top of whatever else the list grants:

| Grant | Gets |
|---|---|
| `octopus-api@write+boards+decisions` | all of `write`, every board tool and every decision tool |
| `octopus-api@read+boards` | all of `read` and the board tools, nothing of `write` |
| `octopus-api@decisions` | only the decision tools |
| `octopus-api@write+board_get+task_merge` | `write` plus those two tools; naming one tool of a group grants only that one |

The daemon's proxy forwards a list that holds `read` or `write` without
filtering it (`internal/mcp/servers.go`, `Restricted()`), so this server is
the one that expands the group and refuses the rest. `?catalog=1` lists every
group so the picker can show them.

**`boards`** (`boards.js`): administer a board, its columns, task types and
automations.

| Tool | Does |
|---|---|
| `board_get` | the board, every column with all its properties, its task types |
| `board_create`, `board_update`, `board_delete` | a board; deleting one with tasks needs `move_to` |
| `column_create`, `column_update`, `columns_reorder`, `column_delete` | columns, always with `board_id` (the daemon would otherwise edit the default board); `column_update` takes any property of `types.StageInfo` |
| `board_types_get`, `board_types_set`, `task_type_icons` | task types; `board_types_set` replaces the whole list, and a type or skip that strands tasks is refused with the count until `move_to`/`move_to_stage` say where they go |
| `automation_list`, `automation_get`, `automation_validate`, `automation_create`, `automation_update`, `automation_set_enabled`, `automation_delete`, `automation_run`, `automation_runs`, `automation_run_get`, `automation_run_cancel` | automations; the recipe travels as `spec`, YAML text (`docs/automations.md`) |

**`decisions`** (`decisions.js`): what a person decides on a task. The daemon
refuses these routes to an agent run; a chat acting for a person ("Act for
me") reaches them, and the daemon holds the call until the person confirms it.

| Tool | Route |
|---|---|
| `task_approval_decide` | `POST /tasks/{id}/approvals/{aid}/decide`; a note is required for anything but `approved` |
| `task_question_answer`, `task_question_cancel` | `POST /tasks/{id}/questions/{qid}/answer` and `/cancel` |
| `task_flag_decide` | `PATCH /tasks/{id}/flags/{flagId}` |
| `task_thread_apply`, `task_thread_resolve` | `POST /tasks/{id}/threads/{threadId}/apply` and `/resolve` |
| `task_merge` | `POST /tasks/{id}/merge` |
| `task_criteria_approve` | `POST /tasks/{id}/criteria/approve` |
| `task_test_cases_waive` | `POST /tasks/{id}/test-cases/waive` |

The workspace assistant (`kind: assistant`) is the one key the daemon lets
answer a question without its person's Confirm, signed as an agent and up to
3 answers per task while it stays in one stage (an admin changes the number in
the assistant's settings). The rest of the group still waits for the person.

**`assistant`** (`assistant.js`): the workspace assistant's own job. The
daemon answers these only to the assistant's key in a chat with the person it
reports to.

| Tool | Route |
|---|---|
| `assistant_send` | `POST /assistant/messages`: writes in its one chat with the person, opening it the first time; capped per hour |
| `assistant_history` | `GET /assistant/messages`: the last messages of that chat from both sides, the actions waiting for Confirm or decided, and whether the person still owes a reply |
| `assistant_goals` | `GET /assistant/goals`: the ideas it drives, with their tasks and progress |
| `assistant_goal_create`, `assistant_goal_update` | `POST /assistant/goals`, `PATCH /assistant/goals/{goal}`: plan, board, tasks, status and closing summary |
| `assistant_chats` | `GET /assistant/chats`: that chat and whether it waits for the person |
| `assistant_notes_get`, `assistant_notes_set` | `GET`/`PUT /assistant/notes` |
| `assistant_wake_at` | `POST /assistant/wake-at`: its next wake-up, 5 to 1440 minutes ahead; asked for in its conversation it always wakes it, asked for in a wake-up only if something changed |

**`catalog`** (`catalog.js`): the workspace's skills and the Workshop. The
daemon runs its writes only for the workspace assistant.

| Tool | Route |
|---|---|
| `skill_get`, `skill_write` | `GET`/`PUT /skills/{name}/files/{path}`, `prompt.md` by default |
| `skill_create` | `POST /skills`, then its text |
| `workshop_list` | `GET /workshop` |
| `workshop_plan`, `workshop_install` | `POST /workshop/plan` and `/workshop/apply`, items of the catalog only |

The assistant's other writes (boards, agents, projects) run without a
Confirm too; `internal/api/assistant_writes.go` has the list of what waits.

## Held for confirmation

When a chat acts for a person, the daemon can hold a call instead of running
it and answer `202 {status: "awaiting_confirmation", action_id, message}`.
Every tool relays that the same way: a normal result (not an error) with those
three fields plus `next`, which tells the agent the person has to press
Confirm in the chat, not to call the tool again and not to report it as done.
`callApi` turns the 202 into a `HeldForConfirmation` it throws, so a handler
that reshapes the daemon's answer cannot mistake the hold for a result.

## Boards: which one an agent writes to

An agent **does not choose** its board. The daemon adds `?task=<id>` to the SSE
URL (`images/snippets/mcp-config.sh`), this server resolves that task's board,
and the everyday tools are pinned to it:

| Tool | Reach |
|---|---|
| `board_current` | where am I: the board, its columns in order, and which one the task is in |
| `task_create` | creates **on my board**. It does not accept `board_id` |
| `task_list` | lists **my board** |

Crossing boards takes **other tools**, and they sit **outside the scope
ladder**: `@read` does not give them and neither does `@write`. The only way to
grant them is to **name them**.

| Tool | Reach |
|---|---|
| `boards_list` | read the catalog of boards |
| `board_tasks_list` | read the tasks of another board |
| `task_create_on_board` | create on an explicit board |
| `task_move_to_board` | move a task to another board (board + column together) |

```json
"mcp_by_stage": {
  "in_progress": ["octopus-api@write"],
  "planning":    ["octopus-api@task_create+task_list+boards_list+task_create_on_board"]
}
```

Two release tools sit outside the ladder too, with scope `release`. They stay
on the run's board but move other tasks or queue a batch against production,
and the daemon itself refuses their routes to a run whose grant does not name
them (`internal/api/run_scope.go`), so a scope here would only list a tool that
fails:

| Tool | Reach |
|---|---|
| `tasks_move_batch` | moves up to 50 tasks of my board forward with a note, through each stage's gate, never jumping an approval |
| `evidence_batch_run` | queues an Evidence batch; against production only cases a person marked safe run. While it waits it sends `notifications/progress` when the call carries a `progressToken`; without one the wait stops at 45 s (`EVIDENCE_WAIT_SILENT_SECONDS`) and returns `batch_id`, `timed_out` and `wait_capped_seconds` |

| `deploy_watch_set` | registers or updates a deploy watch on a project of my task: `github_workflow`, `github_deployment`, `cloud` or `http`, a target and, for the polled two, an interval from 5m to 24h. The daemon generates the automation that opens a release task on each change |
| `deploy_watch_list` | the watches of my task's projects, with the last state and version each saw |
| `deploy_watch_delete` | deletes a watch and its automation |

`stage_tasks_list` and `evidence_batch_get` are plain `read`.

`in_progress` gets all of its own board and no access outside it, which is what
`@write` does. `planning` is an agent that legitimately crosses flows: that has
to be written out.

The list is separated by `+`, not by a comma: `MCP_TOOLS` and the
`thulu.mcp.default.<stage>` import label are CSV, so a comma inside an entry
would be split into phantom servers on the next read. With no suffix,
`octopus-api` defaults to `read`.

The default is closed on purpose: a permission you have to *remember to remove*
ends up granted by accident, and writing to the wrong board raises no error, it
files the work where nobody looks.

**Listing is not granting.** The UI picker probes with `?catalog=1`
(`internal/mcp/probe.go`): with that param `tools/list` returns the whole
surface so the cross-board tools can be **seen and ticked**, but `CallTool`
still answers to the real permission. Without it, the capability would be
invisible on the very screen where it is granted, which makes it impossible to
limit in practice.

Two things happen here and not in the daemon, on purpose:

- **The column is validated before creating or moving.** A stage id can exist
  on several boards or on none; a task sitting in a column its board does not
  have is real and invisible, and from then on every flow question is answered
  by a fallback board.
- **`task_update` cannot change the board.** The API accepts it, so without
  this block the handler's `...patch` would let an undeclared `board_id`
  through, a bypass of the per-tool permission. Moving is what
  `task_move_to_board` is for.

## Which tasks the run's key can touch

This server passes the run's key as is, and the daemon decides. With the key of
a run on task A, the tools that take a task id (`task_update`,
`task_add_comment`, `task_relaunch`, `task_move_to_board`, `task_section_set`,
`task_attach`, `task_clone`, `task_add_dependency`, …) write only to A, its
parent, its sibling or child subtasks, and the tasks A created (the daemon marks
them with `origin_task_id`). On any other task of the workspace they return
`403`. Reading stays open to the whole workspace. No run can decide, skip or
delete an approval. The full rule is in `docs/security-hardening.md`
(section 6).

A chat with no task has no `tasks:write`: it reads the board but does not move
tasks with its key, unless the person delegates permission to it ("Act for me",
`POST /chats/{id}/delegation`).

## Questions and approvals

`task_ask` and `task_request_approval` act on the session's task (`?task=`),
never on an id the model passes. The daemon accepts a question only from the
run that asks it (`POST /tasks/{id}/questions`), and an approval is a gate on
the task this run is moving (`POST /tasks/{id}/approvals`). Without `?task=`,
both fail before calling the daemon.

`task_ask` checks the limits before sending: 1 to 4 questions, a header of at
most 12 characters (characters, not bytes), 0 to 6 options with unique labels
(the answer names the option by its label) and a required `default` if
`blocking` is false. The body goes out with explicit defaults (`blocking: true`,
`multi_select: false`, `allow_other: true`). The tool first returns the
daemon's `instruction` as plain text; on a blocking question it tells the agent
to end its turn, and that is what parks the run.

Answering and approving are the `decisions` group: an agent run gets the
daemon's 403, and a chat acting for a person waits for that person's
confirmation.

## Column skips

`task_skip_add` and `task_skip_remove` take the task `id`, the column's
`stage` and a `reason`; both are scope `write`. A blank reason fails before
calling the daemon. The daemon decides who may add a skip: the run of the
board's refinement stage (`ingest_flags`) while the task sits there, or a
person. Any other agent gets the daemon's 403 `skip_add_refiner_only` back as
the tool error, and nothing changes. Removing is open to every run of the task.
The result's `note` says what happened: a column ahead runs when the task
reaches it, a passed one sends the task back there (`moved_back`), or, when the
caller is the run of the task's current stage, at the end of that run
(`deferred`). The refiner normally skips through `skip:` in `flags.yaml`; the
tool covers a skip decided outside that file.

## Tests

```bash
cd tools/octopus-api && npm install && node --test
```

`server.test.mjs` starts the server against a fake daemon and checks the boards
contract end to end (pinning, column validation, and that the per-tool
allowlist really hides **and** blocks the cross-board tools).

## Port

`:3013` (host) → `:3000` (container). Configured in `tools/docker-compose.yml`.

## Wiring from an agent

The daemon forwards `MCP_OCTOPUS_API_URL` (from its env or from `/mcps`) and the
agent type grants it per stage in `mcp_by_stage` (MCP tab in `/agents/`), as in
the example above. On the agents network the URL is
`http://octopus-api:3000/sse`.

## Health

```bash
curl http://localhost:3013/health
```

## Tools

Tasks (my board): list, get, create, update, delete, clone, relaunch,
add_comment, add_report, subtask_create. `task_update` also takes `type_id`,
`priority`, `archived`, `flow_flags` (a person's call: an agent run gets 403)
and `reason` (required when a person sends the task back).
Task insight (`task-tools.js`, read): task_brief, task_updates, task_comments,
task_usage, task_flags, task_approvals, task_pull_requests, inbox_list,
task_transcript. `task_updates` lists what people said or decided since the
caller's run started (or since `since`); `task_comments` returns the discussion
by thread, which a core column's short brief leaves out. Runs (read):
run_logs (the live container's log, or the stored one once it ended),
run_tool_events, run_breakdown; they take the ids in task_usage's `run_ids`.
Long text keeps its last 60000 characters.
Test library (`library.js`, read): library_search ranks the library cases of
the task's projects by the words of the case about to be written (title words
count double), filtered by feature or by a page path their recording visits;
library_case_get opens one by key (EV-12) with its recorded steps and last
runs. `task_test_case_add` takes `library_case_id` and `reuse`
(library | extend | new); a case written without `reuse` comes back with
`library_matches`.
Project map (`map.js`, read): map_overview lists the pages replays have seen
(by template, `/orders/:id`), map_screen opens one with its variants, every
sighting (environment, test account, version, date, case), its moves in and
out and the shared flows that start on it, map_route finds the shortest
recorded chain of steps between two pages and map_coverage lists the thin
spots. Given `environment` (and `account`), each answer says `here: verified`
or `not_verified`.
Task steering (`task-tools.js`, write): verdict_submit, task_queue_cancel,
task_fork, task_ensure_pr, task_subtasks_order, task_section_delete.
`verdict_submit` files the stage verdict as JSON for the caller's current run;
the daemon refuses a malformed one with the list of what to fix, so the run
fixes it before it exits instead of a missing `verdict.md` blocking the task.
Sections: task_sections_get, task_section_set, task_checklist_check.
Acceptance criteria: task_criteria_get, task_criteria_set. The list is the
source; the daemon writes the `acceptance-criteria` section from it.
Attachments: task_attach, task_attachments, task_attachment_delete.
Dependencies: task_list_dependencies, task_add_dependency,
task_remove_dependency.
Questions and approvals: task_ask, task_request_approval.
Column skips: task_skip_add, task_skip_remove.
Test cases: task_test_cases, task_test_case_add, task_test_case_update,
task_test_case_delete, task_test_case_run. `case` accepts the key (`TC-3`) or
the id. A run with a verdict leaves the case in that status and covered. The
verifies of `evidence_publish` (thulu-browser) whose `case` is a key of the
task are recorded as runs on their own: no need to repeat them with
`task_test_case_run`. Test cases live in their own rows, not in a `## Test Cases` section
(`docs/test-cases.md`). `covers` and `preconditions` are fields of the case.
`task_test_case_run` refuses an `observed` over 280 characters before calling
the daemon (same limit as `task.MaxObservedRunes`). A blocked run can carry
`needs`, `tried`, `tried_result` and `writes_data`. The `needs.kind`
description lists the kinds of the daemon's catalog
(`GET /test-cases/need-kinds`), fetched at `tools/list` and kept for ten
minutes; this server has no list of its own, and the daemon refuses an unknown
kind.
Boards: board_current, boards_list, board_tasks_list, task_create_on_board,
task_move_to_board. Board administration is the `boards` group above.
Agent instances: list, get, stop.
Agent types: list, get_settings, list_prompts, list_files, read_file,
update_settings, write_file, create, delete.
Projects: list, get, create, update, delete.
Release: stage_tasks_list, deploy_contents, tasks_move_batch, evidence_batch_run,
evidence_batch_get, deploy_watch_set, deploy_watch_list, deploy_watch_delete. A wait polls the batch every 10 s (`EVIDENCE_POLL_MS`), at most 600 s.
Catalog: skills_list, tools_list, stages_list.
Environments: environment_list, environment_mapping_list,
environment_mapping_propose.
Custom metrics: custom_metric_list, custom_metric_series.
Dashboards: chart_types_list, dashboard_list, dashboard_get, dashboard_data,
dashboard_propose.

Proposing, yes; approving, no: a person enables a mapping, a custom metric or a
dashboard, and there is no tool for that in any of the three cases.
