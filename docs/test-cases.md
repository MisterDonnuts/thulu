# Test cases

A task's test cases are rows of their own: a key (`TC-1`), a title, a
description, steps, the expected result, a status, and every run that
exercised the case, each with the video, the replayable take (JSON) and the
report it produced. QA reads them in the task's Tests tab, and Tests
(`/tests/`) counts them per project.

## Why a table, when sections live in the body

`docs/task-sections.md` keeps Goal, Definition of Done and the rest in the
markdown body, and that still holds for them. Test cases live outside the body because
they carry what markdown cannot hold without breaking: a status per case, a
history of runs, attachments bound to each run, and a query across every task
of a workspace ("everything failing on this board"). A body section the UI and
agents rewrite on every run would drift under a human edit and cannot be
filtered.

The `## Test Cases` checklist in the body parses and renders.
A task with that section and no rows offers "Import from body", which turns
each `- [ ]` line into a case (`- [x]` lines come in as `pass`, covered). A
line that starts with a key (`- [ ] TC-3: login works`) keeps that key and
drops it from the title; lines whose key or title the task already has are
skipped. Once
a task has rows, the rows are the source of truth and the agent brief lists
them instead of relying on the section.

## Model

`test_cases`

| column | type | notes |
|---|---|---|
| `id` | text pk | generated like every other id |
| `task_id` | text | FK `tasks(id) ON DELETE CASCADE` |
| `key` | text | `TC-<n>`, unique per task; assigned as max+1 when not given; a given key must match `^[A-Za-z][A-Za-z0-9]*-[0-9]+[a-z]?$` |
| `title` | text | required, ≤ 200 chars |
| `description` | text | markdown: context, preconditions, data |
| `steps` | text | markdown, usually a numbered list |
| `expected` | text | markdown: the expected result |
| `priority` | text | `low`, `medium` (default), `high`, `critical` |
| `status` | text | `pending` (default), `pass`, `fail`, `blocked`, `skipped`; `waived` (a person skipped it with a reason, `POST /tasks/{id}/test-cases/waive`) and `queued` (a person gave the agent access and Testing runs it again) are set only by those actions, never by a status edit |
| `covered` | bool | someone exercised it (a run exists, or QA ticked it by hand) |
| `position` | int | order within the task; new cases go last |
| `library_case_id` | text | `''` or the Evidence library case this one comes from; the API takes its key (`EV-12`) or id and refuses a case outside the task's projects |
| `reuse` | text | `library` (run the library case as it is), `extend` (this task changes it), `new` (searched, nothing fits), `''` (nobody looked); `library` and `extend` need `library_case_id`, `new` refuses one |
| `created_by`, `updated_by` | text | author, derived from the credential like comments |
| `created_at`, `updated_at` | timestamptz | |

`UNIQUE (task_id, key)`, index on `(task_id, position)`.

`test_case_runs`

| column | type | notes |
|---|---|---|
| `id` | text pk | |
| `test_case_id` | text | FK `test_cases(id) ON DELETE CASCADE` |
| `task_id` | text | FK `tasks(id) ON DELETE CASCADE`; kept for listing and deletion |
| `verdict` | text | `pass`, `fail`, `blocked`; `waived` for a person's waiver, with the reason as `note` |
| `observed` | text | what was seen, at most 280 characters (the detail goes in `note`) |
| `note` | text | markdown |
| `video_attachment_id` | text | `''` or an attachment of the same task |
| `take_attachment_id` | text | `''` or an attachment of the same task (the take JSON) |
| `comment_id` | text | `''` or a comment of the same task |
| `report_id` | text | `''` or a report of the same task: the evidence report |
| `capture_attachment_ids` | jsonb | array of attachment ids of the same task |
| `evidence_run_id` | text | `''` or the Evidence run that replayed the case from the library |
| `author` | text | |
| `ran_at` | timestamptz | |

Index on `(test_case_id, ran_at DESC)`.

Recording a run sets the case's `status` to the run's verdict and `covered` to
true, in the same transaction. Every attachment, comment and report id a run
names is checked to belong to the run's task (404 otherwise), so a run cannot point at
another tenant's file.

Deleting a task deletes its cases and runs. Deleting an attachment a run points
at leaves the run with a dangling id that the UI shows as "file deleted".

## API

`{case}` accepts the case id or its key (`TC-3`).

| Route | Verb | Role | Does |
|---|---|---|---|
| `/tasks/{id}/test-cases` | GET | viewer | the cases in order, each with its `runs` newest first |
| `/tasks/{id}/test-cases` | POST | developer | add one case, or several with `{cases: [...]}`; returns the created cases |
| `/tasks/{id}/test-cases/import-body` | POST | developer | turn the body's `## Test Cases` checklist into cases; a leading `TC-n:` sets the key; skips keys and titles already present |
| `/tasks/{id}/test-cases/{case}` | PATCH | developer | partial update: `title`, `description`, `steps`, `expected`, `priority`, `status`, `covered`, `position` |
| `/tasks/{id}/test-cases/{case}` | DELETE | developer | removes the case and its runs |
| `/tasks/{id}/test-cases/{case}/runs` | POST | developer | record a run (`verdict` required) |
| `/test-cases` | GET | viewer | cases across the caller's workspace |

`GET /test-cases` query: `status` (comma list), `board_id`, `project_id`,
`q` (matches key, title, task title), `uncovered=1`, `limit` (default 200,
max 1000). Each row is the case with `task_title`, `task_stage`, `board_id`,
`last_run` (or null) and `runs_count`, ordered by task updated_at desc, then
position. The response is `{ "test_cases": [rows], "counts": {status: n},
"covered_counts": {status: n} }`; `covered_counts` counts the covered cases of
the same set.
`counts` has every status, counted over the whole filtered set (not only the
page) with the `status` filter left out, so status filters keep their
totals while one of them is picked.

Answers of the task routes: GET returns a bare array of cases; POST returns
the created cases as an array (201), even for one; `import-body` returns the
created array (200, `[]` when nothing is new); PATCH returns the case; DELETE
returns `{"status":"deleted"}`; a run returns `{ "run": …, "test_case": … }`
(201) so the caller sees the case's new status. The author and `ran_at` come
from the credential and the clock, never from the body.

JSON shapes:

```json
{ "id": "…", "task_id": "…", "key": "TC-1", "title": "…", "description": "…",
  "steps": "…", "expected": "…", "priority": "medium", "status": "pass",
  "covered": true, "position": 1, "created_by": "…", "updated_by": "…",
  "created_at": "…", "updated_at": "…",
  "runs": [ { "id": "…", "test_case_id": "…", "task_id": "…", "verdict": "pass",
              "observed": "…", "note": "…", "video_attachment_id": "…",
              "take_attachment_id": "…", "comment_id": "", "report_id": "…",
              "capture_attachment_ids": ["…"], "author": "…", "ran_at": "…" } ] }
```

`GET /tasks/{id}` includes `test_cases` (with runs) next to `comments` and
`attachments`, so the drawer needs no extra request.

Every write records a task timeline event (`test_case_added`,
`test_case_updated`, `test_case_deleted`, `test_case_run`) and notifies the
`tasks` live topic so an open drawer refreshes without waiting for the poller.
A run-scoped key may write the test cases of its own task, as with comments.

Export/import carries cases and runs with their ids. Clone copies the cases
(status back to `pending`, not covered, no runs). Fork copies the cases the
same way.

## Agents

MCP tools in `octopus-api`:

| Tool | Scope | Does |
|---|---|---|
| `task_test_cases` | read | list the task's cases with their runs |
| `task_test_case_add` | write | add one or several cases |
| `task_test_case_update` | write | edit fields, status or covered |
| `task_test_case_delete` | write | remove a case |
| `task_test_case_run` | write | record a run with its evidence ids |
| `task_add_report` | write | file a markdown report in the Reports tab; its id is the run's `report_id` |
| `library_search` | read | search the test library of the task's projects by words, feature or page path |
| `library_case_get` | read | one library case by key, with its recorded steps and last runs |

### Library first

Test design searches the library before writing a case and says where each
case comes from with `reuse`. `POST /tasks/{id}/test-cases` answers each case
written without `reuse` with `library_matches`: the library cases whose title
and steps share at least half their words with it (Dice coefficient, accents
folded, words of 4 letters or more), at most 3.

When a tester agent's stage starts and the task has cases with
`reuse: library` that do not pass yet, the dispatcher holds the launch and
queues a batch (trigger `library`) of those library cases on the first
project's Sandbox at the task's branch. When it closes, each pass or fail
becomes a run of the task case (`evidence_run_id`, author `octopus`); a
blocked, errored or canceled run records nothing. If every case of the task
then passes, the task moves on as if the tester had finished; otherwise the
tester starts and its brief lists the replayed cases ("Already replayed from
the test library"). Without a Sandbox, a branch or a library case the
Sandbox runs, the tester starts as before and runs them itself.

A case with `reuse: library` never becomes a candidate (the library already
has it). One with `reuse: extend` becomes a candidate that proposes merging
into its library case (reason `extends_library`).

The task brief (`GET /tasks/{id}/brief`) lists the cases with key, title,
expected and status, so every stage sees them. The `octopus-test-cases` system
skill explains these tools to the agent; every run whose stage wires
`octopus-api` receives it.

`thulu-browser`'s `evidence_publish` posts its report to the task's Reports tab
(`POST /tasks/{id}/reports`, kind `evidence`), so the comment thread keeps only
the conversation. It also records runs by itself: every verdict whose `case`
equals a case key of the task becomes a run of that case, with the video, the
take, the captures and the `report_id` of that report. Several verdicts with
the same `case` make one run: `fail` if any failed, `blocked` if a failed step
of the replay kept one of its checks from running, `pass` only when every check
ran and passed. In a before/after, the
"after" side is the one recorded. Keys the task does not have are listed in
the tool's answer and not recorded.

## Web

The task drawer's Tests tab groups the cases by result: failed, need a
person, running again, untested, skipped and passed, with passed cases folded
after the third. An open case leads with one message for its state: who
passed it, in which round and what they saw, with the video and the checks of
the take (each check seeks the video); what was expected and seen when it
failed; what is missing, with Give access, Test it by hand or Skip with a
reason when it is blocked; who skipped it and why, with Test again. "How it's
tested" stays folded unless the case waits for a person. The More menu
changes the result by hand, edits the case, proposes it for the library or
opens it there, shows its runs and technical details, and moves or deletes
it. Each row says whether the case is in the library (with its `EV` key),
proposed, expired or left out.

`/tasks/?board=<board>#task-<id>/<key>` opens the drawer on that case (the
board is optional; links from Tests always send it so the board behind the
drawer is the task's).

Tests (`/tests/`) lists the projects with tests in their tasks, and a project's
Summary shows each task's test rounds; each row links to the task's Tests tab.
