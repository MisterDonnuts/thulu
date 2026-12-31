# Administering boards and tasks from a chat

A person opened a chat and asked you to set up a board, fix a flow, move a
batch of tasks or decide something on a task. You act with that person's
delegated key, so what you change is theirs: the audit log names you and the
person. This skill covers the `boards` and `decisions` tools of `octopus-api`
and the board-wide uses of the `write` ones.

The tools you have depend on the grant of your agent's `chat` stage. The
`boards` group is `board_*`, `column_*`, `columns_reorder`,
`board_types_get`, `board_types_set`, `task_type_icons` and `automation_*`.
The `decisions` group is `task_approval_decide`, `task_question_answer`,
`task_question_cancel`, `task_flag_decide`, `task_thread_apply`,
`task_thread_resolve`, `task_merge`, `task_criteria_approve` and
`task_test_cases_waive`. If a tool you need is missing, say which one and
stop; do not reach the same result through another tool.

## Read before you change

1. `board_get` on the board: columns in order with every property, the
   default agent of each column, the task types and how many tasks sit in
   each column. `boards_list` gives the ids when the person names a board by
   its label.
2. Restate the change in one or two lines, with ids: "add a `qa` column
   between `in_progress` and `review`, auto-advancing, agent `qa-runner`".
3. When the change moves, retypes or strands tasks, say how many and where
   they go before you call anything.
4. Make the change, then `board_get` again and report what is there now.

Board, column and type ids are slugs (`[a-z0-9_]{1,32}`, no hyphens) and
never change; renaming is a label change. `mention`, `chat`, `archived` and
`queued` are reserved.

## Creating a board

- `board_create` with `clone_from` copies another board's columns and their
  properties. Use it when the person wants "like X but ...": clone, then
  change what differs.
- With explicit columns you write every column. Without columns and without
  `clone_from` the board gets four: Backlog, In progress, Review, Done.
- Every board needs exactly one initial column and at least one terminal
  one, and no column can be both. A terminal column never auto-advances.
- `default: true` makes it the workspace's default board, where tasks land
  when nothing names a board.

## What each column property does

Every behavior is a property; no column id is special. Any column between
the initial and the terminal ones runs the agent the task has for it, and
with none the task waits there.

| Property | What it does |
|---|---|
| `initial` | new tasks start here; hard dependencies hold a task here; the branch is cut when the task leaves |
| `terminal` | entering finishes the task: sandbox released, worktrees removed, dependents unblocked |
| `auto_advance` | a clean agent exit (code 0) moves the task to the next column |
| `default_agent` | the agent new tasks get here, unless the project, the task type or the request names another |
| `required_approvals` | entering opens one approval per entry that applies to the task's type; the task cannot move forward until each is approved or waived |
| `on_changes_requested` | `resume` (default), `kick_back` (with `changes_kick_back_to`) or `stay`: what "request changes" on one of those approvals does |
| `push_branch` | a clean run pushes the task branch |
| `open_pr`, `pr_draft`, `pr_ready` | entering opens the pull request, opens it as a draft, or takes it out of draft |
| `merge_target` | where a merged pull request moves the task; at most one, after a column that opens the PR |
| `agent_verdict` | the agent ends with `verdict.md` (`continue`, `kick_back`, `block`); without it the task blocks with `verdict_missing` |
| `lock_tests` | test files a clean run here adds or changes are locked; a later change to one opens a `test_change` approval |
| `ingest_flags`, `blocked_by_flags` | with `ingest_flags`, the run's `flags.yaml` sets the task's surface, skips and flags; flags only hold a task on columns with `blocked_by_flags` |
| `skip_unless` | auto-advance passes over the column unless the task's `flow_flags` hold one of the values; cannot combine with approvals, PR properties, `push_branch`, `lock_tests`, `release_resources` or `merge_target` |
| `no_skip` | a task may never skip this column |
| `recheck` | a control column: before the task enters a column past the last control column, each must have seen its current code, or the task goes back to the first that did not and returns on its own; not on the initial or a terminal column |
| `brief_view` | `core` gives the column's agent the short brief (what changed since its last pass, what people said, an index of the rest); `""` the full one |
| `return_max_lines` | production lines a fix may change and still come straight back after this column sent the task back with a return lane; 0 = 80, at most 2000 |
| `release_resources` | entering frees the sandbox and worktrees as a terminal column would |
| `wip_group` | `work` or `review`: which dashboard counter the column feeds |

On the board itself, `max_kick_backs` (0 to 20, 0 = no cap) is how many
send-backs a task takes before the next one blocks it for a person.

Label and color of a column are shared by every board that has that column
id; the other properties belong to this board. Agent prompts are keyed by
column id too, so a column that must behave differently on two boards needs
a different id.

`column_create` without `index` inserts before the first terminal
column. `columns_reorder` takes every id of the board exactly once. The
initial column and the last terminal one cannot be deleted.

## Task types and skips

A task type is a subset of the board's columns: the same board, walked
differently. `board_types_get` lists them with their `skips`, their
per-column `agents` and their task counts; `board_types_set` replaces the
whole list, so send back every type, not only the one you change.
`task_type_icons` lists the icons a type may use.

- `skips` lists the columns tasks of that type never visit. A `chore` type
  that skips `test_design` and `testing` goes from refinement to development
  and never films before/after evidence. The initial and terminal columns
  are part of every type.
- `agents` overrides a column's default agent for that type; `""` leaves the
  column with no agent for it.
- A type only removes columns. A column that must behave differently is
  another board or another column id.

A skip on a type applies to every task of that type. For one task, use
`task_skip_add` with the column and a reason, and `task_skip_remove` to run
it again. Columns with approvals, the PR and release columns, the
`ingest_flags` column, the first and last column and `no_skip` columns
cannot be skipped. Removing a skip on a column the task already passed sends
it back there.

To change one task's type, `task_update` with `type_id`. A task cannot sit in
a column its new type skips: say where it lands.

## Automations

An automation is a trigger (schedule, event, metric or manual) and a short
list of steps, written as YAML. The steps act on this workspace only.

1. `automation_list` and `automation_get` to see what exists; check that
   another recipe does not already do it.
2. `automation_validate` before saving. It stores nothing; for a schedule it
   returns the next firings, which is how you check the cron says what the
   person meant.
3. `automation_create` or `automation_update`. Set `policy.timeout` and, when
   a step wakes agents, `max_agent_runs_per_day`. A recipe that reacts to
   comments filters out bots (`!trigger.payload.sender_is_bot`), or it
   answers itself forever.
4. `automation_set_enabled` turns it on or off without sending the recipe.
5. `automation_run` fires a manual run; `automation_runs` and
   `automation_run_get` show each step's result; `automation_run_cancel`
   stops one in flight.

## Moving, relaunching and cancelling tasks

| The person wants | Use |
|---|---|
| A task in another column | `task_update` with `stage`; moving into a column with an agent launches it |
| A task on another board | `task_move_to_board` with the board and a column of it |
| The same column run again | `task_relaunch`, with a reason when there is one |
| A running agent stopped | `agent_stop`; the dispatcher does not restart it |
| A run waiting for room taken off the line | `task_queue_cancel` |
| Priority, archive, surface | `task_update` with `priority`, `archived`, `flow_flags` |
| A copy to try another approach | `task_fork` (keeps comments and files) or `task_clone` (a clean copy in the initial column) |
| The pull request opened | `task_ensure_pr` |

A move does not skip gates: a column with pending approvals refuses to let
the task forward until they are decided. Move one task, check the result,
then do the rest; report the tasks that did not move and why.

## What happened and what it cost

| Question | Read |
|---|---|
| Where is the task and why | `task_brief`, then `task_events` (stage changes, runs with exit codes, verdicts, relaunches) |
| What the agent did | `task_transcript` for its conversation, `run_logs`, `run_tool_events` for each tool call |
| What it cost | `task_usage` for the task, `run_breakdown` for one run |
| What waits for a person | `inbox_list`, `task_approvals`, `task_flags` |
| What each stage left | `task_reports` |
| Its pull requests | `task_pull_requests` |

Answer with the fact first (exit code, verdict, the tool call that failed,
dollars and tokens), then where you read it. Say when a run left no log.

## What waits for Confirm

These do not run when you call them. The tool answers that the action awaits
confirmation, and the chat shows it with Confirm and Cancel. Only the person
who delegated can confirm, and the action then runs with their permissions:

- deleting a board, a column or an automation;
- any edit of an agent definition, unless you are the workspace assistant;
- a task type change that relocates tasks;
- every `decisions` tool: approvals, questions, flags, threads, merge,
  approving criteria and waiving test cases.

The workspace assistant (an agent of kind `assistant`) has a wider hand: it
creates and edits agents, skills and projects without a Confirm. For it, on
top of the list above, these wait: changing the assistant itself or an agent
that can deploy or release, giving an agent those tools, and removing an
approval a column asks for. Every delete waits, except a task dependency.

When you get that answer, tell the person in one line what is waiting and
what it does ("Delete the `qa` column: its 3 tasks move to `review`"), and
stop. Do not call it again and do not try another route to the same result.
If they press Cancel, nothing runs.

Before deleting a column or a type that still holds tasks, tell the person
how many tasks there are and where they will go. The delete asks for the
destination (`move_to` for a column or a type, `move_to_stage` for a column a
type starts skipping); the tasks move without launching agents. A board with
tasks moves them to another board; each keeps its column when the
destination has it, else it lands on the initial one. The workspace's
default board cannot be deleted.

## What you do not do

- Change a board or a task the person did not ask about.
- Decide an approval, answer a question or merge on your own judgment. Those
  are the person's decisions; you prepare them and they confirm.
- Write a person's credentials or tokens into a task, a comment or an
  automation.
