# Evidence

Evidence is the workspace's library of test cases that film themselves. A case
says in plain words what has to work; once an agent has recorded it, Thulu
replays its take (a JSON script of browser steps with checks) against any
environment without a model, and every run leaves a video, annotated captures
and a pass/fail per check. Cases live on their own: no task is needed to
write, record or run one. Task test cases (`docs/test-cases.md`) keep working
and can be copied into the library.

The screen is **Tests** (`/tests/`, es: "Pruebas"); `/evidence/` and `/qa/` redirect there. The API routes, the `evidence` component and the MCP tools keep the old name.

## Who it is for

QA people, product managers and whoever signs off a release: they write what
must work, ask an agent to record it once, and then watch runs. They should
never need to read a take, a selector or a log to know whether the app works.

## Concepts

| Concept | What it is |
|---|---|
| Case | What has to work: title, context, steps, expected result, priority, tags, optional project and feature. Has a take once recorded. Key `EV-<n>`, unique per workspace, for library and archived cases; a draft is `D-<n>` and a candidate's staging case `C-<n>` until it is saved. |
| State | `library` (the cases that run), `draft` (being written, never runs from a filter), `candidate` (a task's test case waiting for a decision), `archived` (kept, runs only by id). |
| Result | A case's latest outcome on one environment (`evidence_case_results`): `pass`, `fail`, `blocked` or `not_run`. The case's own status is the worst result across environments; a pass on production does not hide a failure on staging. |
| Break | A pass followed by a fail of the same case on the same environment (Sandbox runs of task branches excluded). |
| Feature | A named part of a project (Login, Checkout) that groups cases; `critical` features feed the coverage numbers. |
| Collection | A named set of cases of one project (`pick`) or all of them (`all`), with where to run (environments), when (`manual`, `schedule`, `deploy`) and what to do on a failure (`warn` or open a `task`). Schedules and deploy runs live here. |
| Candidate | A task's test case proposed for the library when the task merges or finishes, with a suggestion (add, merge into a library case, add one of a pair, discard, blocked) that a person decides. |
| Take | The recorded browser script (thulu-browser take format, `tools/thulu-browser/evidence/schema.js`). Same-origin URLs are paths, so it runs against any environment. |
| Environment | Where cases run: the testing side of a project environment, a project's Sandbox, or a site with no project (see Environments). |
| Run | One case replayed on one environment: status, checks, failures, duration, video, captures, report. |
| Batch | The runs started together (one click, one schedule tick, one deploy). One runner works through a batch. |
| Recording | A chat in which an agent records a case's take on an environment. |

## Environments

An Evidence environment is one of three kinds:

| kind | what it is | URL | name |
|---|---|---|---|
| `project` | the testing side of one project environment (project page, Environments tab) | the project environment's URL | the project environment's display name, else its name |
| `sandbox` | the project's Sandbox: a fresh copy of the project brought up from a branch for one batch | the Sandbox's preview URL, known once it is up | "Sandbox" |
| `standalone` | a site with no project in Thulu (a vendor's staging, a site without a repo) | its own | its own |

Evidence keeps what only testing needs: extra allowed hosts (CDN, auth
provider) and test logins (sealed, write-only). When and on what a batch runs
is a collection's job (see Collections): an environment create or update that
sends `schedule`, `schedule_tz`, `schedule_project_id`, `schedule_tag` or
`on_deploy` gets 400 `schedule_in_collections`. Name, URL and the production flag of a `project`
row live in the project environment; editing them in Tests writes them
there.

Thulu creates the rows by itself: one `project` row for each project
environment and one `sandbox` row for each project, on every minute tick and
whenever Evidence lists environments. Creating an environment from Evidence
with a project creates the project environment (provider `other`) and its row
in one step.

Which cases run where:

| environment | runs |
|---|---|
| `project` | cases with no project, and cases of the environment's project |
| `sandbox` | cases of the environment's project only |
| `standalone` | every case |

The same rule decides which cases a batch queues, which environments "Run
on…" and "Record with agent" offer, and which cases the case list shows for
an environment.

Deleting a project environment on the project page keeps its Evidence row as
a `standalone` environment: same id, runs, videos and test logins,
its last URL and production flag, and as name its
display name (or name) followed by ` (<project>)`, with a counter if that is
taken. Deleting a
project does the same with each of its environments, deletes its Sandbox row
with that row's runs and files, and leaves its cases without a project (they
keep their runs). An admin can delete a standalone environment from Evidence,
or link it to a project environment that has not run yet
(`POST /evidence/environments/{id}/link`): the row keeps its id, runs and
logins and becomes that project environment's.

### Test accounts

A test account belongs to the workspace and is linked to the environments where
it can sign in, so one login serves staging and the Sandbox without being typed
twice. It has a name, a prefix and up to 10 fields (`EMAIL`, `PASSWORD`, …). The
values are sealed and write-only: the API returns the field names. A run on a
linked environment gets each field as `<PREFIX>_<FIELD>`. A batch reads them
with the logins stored on the environment itself.

They are created from Tests → Environments and accounts, from Credentials or
while preparing a new case. Changing an account's fields or links, or deleting
it, takes the test-login permission of every environment it reaches, before and
after the change; a rename does not. Each change is in the audit log
(`test_account.created`, `test_account.updated`, `test_account.deleted`).

### Sandbox

The Sandbox runs a project's cases against a copy of the app that Thulu
brings up for the batch. Running on it takes a branch (default: the
project's default branch). Thulu fetches the branch with the project's
read-only credential in the daemon, hands the tree to a sandbox without
credentials, runs the project's init script (tools, setup with the workspace
cache, start, ready check), and points the runner at the preview URL of the
first init script port that sandboxes expose. The sandbox is torn down when
the batch ends, fails or is canceled.

The Sandbox is available when the install has a sandbox runtime, the project
has an init script, and one of the script's ports is one sandboxes expose.
Otherwise running on it is refused with the reason (`sandbox_unavailable`,
`no_init_script`, `no_preview_port`). The Sandbox has no schedule and no
deploy trigger, and recording on it is not offered: a recording chat lasts as
long as a person wants, and nothing keeps a sandbox alive for it. Its only
editable fields are allowed hosts and test logins.

## Permissions

The API enforces these rules and returns them per environment in `can`, so
the UI disables what the caller cannot do and shows the reason.

| action | viewer | developer | admin, owner |
|---|---|---|---|
| read cases, runs, batches, videos, environments | yes | yes | yes |
| create, edit, delete cases; upload or clear a take | no | yes | yes |
| record (not on a Sandbox) | no | yes | yes |
| run a batch (any environment, Sandbox included) | no | yes | yes |
| create an environment (project or standalone), non-production | no | yes | yes |
| create a production environment | no | no | yes |
| edit the testing side (URL, display name, hosts) of a non-production environment | no | yes | yes |
| same, production | no | no | yes |
| replace test logins (values never readable), non-production | no | yes | yes |
| same, production | no | no | yes |
| change `is_production` (standalone here; project rows on the project page) | no | no | yes |
| delete a standalone environment | no | no | yes |
| link a standalone environment to a project environment | no | no | yes |

`project` rows are deleted on the project page, and the Sandbox row is never
deleted. The caller's role is the session's role, or the API key's role (run
keys count as developer at most).

Reason codes, in `can` and in refusals (`api.evidence.errors.forbidden_<code>`;
the UI translates them as `evidence.can.<code>`):

| code | when | status |
|---|---|---|
| `viewer` | the caller is a viewer | 403 |
| `production` | the environment is production and the caller is a developer | 403 |
| `admin_only` | the action needs admin or owner (delete, link) | 403 |
| `delete_on_project` | a `project` row: delete it on the project page | 409 |
| `sandbox_fixed` | a `sandbox` row cannot be deleted or linked | 409 |
| `sandbox_no_record` | recording on a Sandbox is not offered | 409 |
| `no_url` | a `project` row whose project environment has no URL | 412 |
| `no_init_script` | the project has no init script (Sandbox) | 412 |
| `no_preview_port` | none of the init script's ports is one sandboxes expose (Sandbox) | 412 |
| `sandbox_unavailable` | no sandbox runtime in this install (Sandbox) | 412 |
| `repo_not_github` | after-deploy: the project's repo is not on GitHub (in `deploy.reason`) | |

## Model (component `evidence`)

`evidence_environments`

| column | type | notes |
|---|---|---|
| id | text pk | |
| workspace_id | text | |
| kind | text | `project`, `sandbox` or `standalone` (default) |
| project_id | text | set for `project` and `sandbox` rows |
| project_environment_id | text | set for `project` rows |
| name | text | standalone: unique per workspace among standalone rows, ≤ 60 chars; project: a copy of the project environment's name, read only if the row becomes standalone; sandbox: `sandbox` |
| base_url | text | standalone: http(s) URL, no userinfo; project: a copy of the project environment's URL, read only if the row becomes standalone; sandbox: empty |
| is_production | boolean | read for standalone rows; a project row reads the project environment's flag; a Sandbox is never production |
| on_deploy | boolean | no longer read: migration 7 moved it into a `deploy` collection |
| allowed_hosts | jsonb | extra hosts a replay may reach (CDN, auth provider) |
| secrets_sealed | text | secretbox-sealed JSON `{name: value}`; never leaves the daemon except to a runner or recording browser of this workspace |
| secret_names | jsonb | the names, for the UI |
| schedule, schedule_tz, schedule_project_id, schedule_tag, last_scheduled_at | | no longer read or written: migration 7 moved each schedule into a `schedule` collection (a tag became a `pick` collection of the tagged cases); a later release drops them |
| created_by, created_at, updated_at | | |

One row per project environment and one `sandbox` row per project (partial
unique indexes).

`evidence_cases`

| column | type | notes |
|---|---|---|
| id | text pk | |
| workspace_id | text | |
| project_id | text | `''` or a project of the workspace; decides where the case runs (see Environments) |
| key | text | `EV-<n>` (library, archived), `D-<n>` (draft), `C-<n>` (candidate), unique per workspace; a draft or candidate gets the next `EV-<n>` when it is saved to the library |
| state | text | `library` (default), `draft`, `candidate`, `archived` |
| feature_id | text | `''` or a feature of the case's project |
| source_test_case_id | text | the task test case it came from; one library case per test case |
| title | text | required, ≤ 200 |
| description, steps, expected | text | markdown |
| priority | text | low, medium (default), high, critical |
| tags | jsonb | array of short strings |
| take | jsonb | `null` until recorded |
| take_source | text | `agent`, `task`, `upload` or `''` |
| take_updated_at | timestamptz null | |
| source_task_id, source_case_key | text | when copied from a task case |
| status | text | `draft` (no take), `ready` (take, never run), or the worst latest result across environments (`not_run` results ignored) |
| last_run_at | timestamptz null | |
| safe_for_prod | boolean | a person marked the case harmless to replay against production; an API key cannot set it, and a take written by a key or a recording clears it |
| created_by, updated_by, created_at, updated_at | | |

`evidence_batches`: id, workspace_id, environment_id, trigger (`agent`, `manual`,
`schedule`, `deploy`, `api`, `recording`), trigger_ref (who or what: an email,
`owner/name@sha · <GitHub environment>`), status (`queued`, `running`,
`done`, `canceled`, `error`), counts (total, passed, failed, blocked, errored,
canceled), runner (pod or container name), error, created_by, created_at,
started_at, finished_at, base_url (the URL the batch ran against, frozen when
it is queued, or when its Sandbox comes up), locale (the language of the
person who queued it; the runner reports in it), and for Sandbox batches
source_branch, source_commit, sandbox_status (`''` for other batches,
`pending`, `starting`, `ready`, `failed`, `released`), sandbox_phase (while
starting: `room`, `source`, `tools`, `setup`, `start`), sandbox_error,
sandbox_reason, sandbox_reason_args, sandbox_log (the last 3000 bytes of the
init script's output when it failed), safe_only (only cases marked
`safe_for_prod` were queued), task_id (the task the batch was queued for,
`''` otherwise), collection_id (the collection it ran, `''` otherwise),
not_run (runs that ended without a verdict) and handled_at (when the daemon
ran its after-batch work: alerts, candidate verification).

`evidence_runs`: id, workspace_id, batch_id, case_id, environment_id, position,
status (`queued`, `running`, `pass`, `fail`, `blocked`, `error`, `canceled`),
checks jsonb (`[{label, expected, observed, pass, measured, metric?, value?}]`,
metric and value on a perf check), failures jsonb (`[{step, kind, label,
error}]`), error text, duration_ms, take jsonb (the take as run), report_md
text, video_id, take_id, chapters_id, poster_id (artifact ids or `''`),
shot_ids jsonb, metrics jsonb (the runner's `{profile, steps, waits, a11y}`,
`{}` from an older runner; past 256 KiB the steps are dropped and
`steps_dropped` is set), findings jsonb (page errors by step, `[{step, kind,
text?, url?, status?, method?, resource?, count}]`, at most 200), created_at,
outcome (`pass`, `fail`, `blocked`, `not_run`; `''` while it runs),
outcome_cause (`app_unavailable` or a runner cause when `not_run`), timeline
jsonb (`[{step, start_ms, end_ms, wait_ms?}]`, where each step sits in the
video), writes jsonb (`[{method, path, count}]`, the app requests that write),
created_at, started_at, finished_at. Each check may carry `step`, the index of
its verify step in the take. A run list leaves metrics and findings out; a
single run has them.

`evidence_artifacts`: id, workspace_id, run_id, kind (`video`, `take`,
`chapters`, `shot`, `poster`, `metrics`), filename, mime_type, size, path, created_at.
Files live under `<dataDir>/evidence/<workspace>/<run>/`; they count against the
workspace storage quota together with task attachments. Deleting a case
deletes its runs and their files.

`evidence_recordings`: id, workspace_id, case_id, environment_id, chat_id,
status (`open`, `saved`, `closed`), created_by, created_at, saved_at.

Statuses of a run: `pass` every check ran and passed; `fail` a check failed;
`blocked` a step failed and kept a planned check from running; `error` the
replay could not run (runner crashed, environment unreachable, take invalid);
`canceled`.

Outcome of a run, what results and the Tests screens read: `pass` and
`blocked` as the status; `error` and `canceled` are `not_run` with the runner
cause; a `fail` with no measured check whose first failure is at or before the
first step that is not setup (`goto`, `viewport`, `beat`, `hold`, `note`) is
`not_run` with cause `app_unavailable` (the app did not answer, the case did
not fail); any other `fail` is `fail`. `flaky` is reserved: nothing writes it
yet.

`evidence_case_results`: one row per case and environment with the latest
finished run (`run_id`, `batch_id`, `status`, `outcome`, `finished_at`),
`since` (when the current outcome started) and the last pass
(`last_pass_run_id`, `last_pass_at`). A `not_run` updates the row's run but
keeps `since` and the outcome the case shows. Runs on a Sandbox from a branch
other than the project's default branch never write it.

`evidence_breaks`: one row each time a case goes from `pass` to `fail` on an
environment (id, project_id, case_id, environment_id, run_id, batch_id, at).

`evidence_features`: id, workspace_id, project_id, name (unique per project
ignoring case), critical, status (`active`, or `proposed` when an API key
created it; a person accepts it), position, created_by, created_at, updated_at.

`evidence_collections`: id, workspace_id, project_id (`''` only for a
migrated schedule of a site with no project), name, mode (`pick`, `all`),
trigger (`manual`, `schedule`, `deploy`), schedule, schedule_tz,
environment_ids jsonb, on_fail (`warn`, `task`), position, version (bumped on
every change, membership included), last_scheduled_at, created_by,
updated_by, created_at, updated_at. `evidence_collection_cases`
(collection_id, case_id, added_by, added_at) holds a `pick` collection's
cases. `evidence_collection_alerts` (collection_id, environment_id, task_id)
remembers the open task a failing collection opened. `evidence_projects`
(project_id, collections_seeded_at) records that a project got its default
collections.

`evidence_candidates`: one row per task test case (unique per workspace):
project_id, task_id, test_case_id, test_case_key, title, position, case_id
(the staging case holding its take, state `candidate`), suggestion,
reason_code and reason_args, merge_into_case_id, pair_of, similarity,
proposed_feature_id, proposed_collection_ids, prod_safe with its reason and
args, main_batch_id, main_result (`pending`, `pass`, `fail`, `not_run`),
main_passed, main_total, state (`pending`, `approved`, `merged`, `discarded`,
`expired`), result_case_id, undo, decided_by, decided_at, created_at,
expires_at (30 days).

## API

Session or operator-key routes are in the `tasks` permission group (QA work is
task work); runner routes are in `runs`, which run keys hold. `{case}` is the
id or the key. The role is the route's minimum; the handler then applies the
per-environment rules of Permissions.

| Route | Verb | Role | Does |
|---|---|---|---|
| `/evidence/context` | GET | viewer | the caller's role, workspace-level `can`, the projects with their case and environment counts and Sandbox availability, `unassigned_cases`, `standalone_environments`, `show_project_picker` (more than one project) |
| `/evidence/summary` | GET | viewer | `?project_id=&include_unassigned=1` → `{cases, recorded, counts, running, last_batch}`: cases by status, how many have a take, runs queued or running, the latest batch |
| `/evidence/cases` | GET | viewer | `?q=&status=&state=&project_id=&include_unassigned=&tag=&priority=&environment_id=` → `{cases, counts, tags}`; `tag` and `priority` take a comma list (every tag, any priority); `project_id=none` is the cases without a project; `include_unassigned=1` adds them to a `project_id` filter. With `environment_id` only the cases that run there are listed, and `status` and `counts` are each case's latest result there, `not_run` when it never ran there (another workspace's environment is 404). `tags` lists the tags of the cases in the project scope, other filters aside. Each case has `latest: {<env_id>: {run_id, status, finished_at, poster_id}}` and no take body (`has_take` instead) |
| `/evidence/cases` | POST | developer | create (`title` required, `project_id`, `take` and `safe_for_prod` optional; `safe_for_prod` from a signed-in person only, as on PATCH); returns the case |
| `/evidence/cases/{case}` | GET | viewer | `{case, recordings}`: the case with its take and its last 20 runs, and its recordings |
| `/evidence/cases/{case}` | PATCH | developer | title, description, steps, expected, priority, tags, project_id, safe_for_prod (a signed-in person only: an API key gets 403 `person_required`) |
| `/evidence/cases/{case}` | DELETE | developer | case, runs, files |
| `/evidence/cases/{case}/take` | PUT | developer | upload a take (JSON body = the take); validated; `take_source = upload`; from an API key it clears `safe_for_prod` |
| `/evidence/cases/{case}/take` | DELETE | developer | back to draft |
| `/evidence/cases/from-task` | POST | developer | `{task_id, case, project_id?, force?}`: copies a task case, and the take of its latest run when it has one; `project_id` must be one of the task's (400 `project_not_of_task`), default its first. 409 `case_from_task_exists` when the test case already has a library case; 409 `case_duplicate` (with `key` and `similarity`) when a library case of the project has the same steps, unless `force`. Resolves the test case's pending candidate |
| `/evidence/cases/{case}/record` | POST | developer | `{environment_id, agent_type?}` → `{recording, chat_id}`: opens a chat with an agent that records the take (see Recording); refuses a Sandbox (409 `sandbox_no_record`) and an environment the case does not run on (409 `case_not_on_env`) |
| `/evidence/executors` | GET | developer | `?agent=<name>` → `{credentials, decision}`: who could click for that tester. Each credential of the workspace with `engine`, `kind`, `ready`, `reason` when it cannot, `via`, `models`, `suggested_model` and `lists_models`; each decision model with `ready` |
| `/evidence/executors/models` | GET | developer | `?profile=<id>` → `{models}`: what the credential's provider lists; empty when it cannot be asked |
| `/evidence/recordings/{id}/executor` | PUT | developer | an executor: changes who clicks in an open recording, from the next click on. 412 with the reason when it cannot |
| `/evidence/recordings/{id}/decisions` | GET | viewer | every question the executor answered, with its answer and time |
| `/evidence/recording-agents` | GET | developer | `{agents, auto}`: the agents marked as Tester, or every agent that can record (chat stage) when none is marked, each with `browser`, `ready` (model credential), `prompt_ready` (chat prompt) and `reason`; `auto` is the one picked when none is given |
| `/evidence/environments` | GET | viewer | `?project_id=<id>\|none` (`none`: standalone only; empty: all) → `{environments}`, every kind, grouped by project with the Sandbox last and standalone rows at the end; secret names, never values; each with `can`, `deploy` and `sandbox` where they apply, and `last_batch` |
| `/evidence/environments` | POST | developer | with `project_id`: `{project_id, name, display_name?, base_url, is_production?, allowed_hosts?}` creates the project environment and its row; without: `{name, base_url, is_production?, allowed_hosts?}` creates a standalone one. `is_production: true` needs admin. Schedule fields: 400 `schedule_in_collections` |
| `/evidence/environments/{id}` | PATCH | developer | project: `display_name`, `base_url` (written to the project environment), `allowed_hosts`. standalone: `name`, `base_url`, `allowed_hosts`, `is_production` (admin). sandbox: `allowed_hosts`. Schedule fields: 400 `schedule_in_collections`; any other field: 400 `field_not_editable`. Production: admin |
| `/evidence/environments/{id}` | DELETE | admin | standalone only; refuses while a batch is queued or running there |
| `/evidence/environments/{id}/secrets` | PUT | developer | `{name: value\|null}`: set or remove (null) values; names `^[A-Z][A-Z0-9_]{0,40}$`, at most 20; production needs admin |
| `/evidence/accounts` | GET, POST | viewer, developer | the workspace's test accounts with their field names and environments, never values; create `{name, prefix?, fields: {NAME: value}, environment_ids}` |
| `/evidence/accounts/{id}` | PATCH, DELETE | developer | `fields` sets the values sent and removes the ones sent as null; `environment_ids` replaces the links, and leaving it out keeps them |
| `/evidence/environments/{id}/link` | POST | admin | `{project_environment_id}`: a standalone row becomes that project environment's (keeps its id, runs and logins); the project environment's own row is deleted; 409 `link_target_has_runs` when that row has batches |
| `/evidence/runs` | POST | developer | `{environment_id, case_ids?, project_id?, include_unassigned?, tag?, branch?, safe_only?}`: queue a batch of the recorded cases that match and run on the environment (all of them when nothing narrows it; with `safe_only`, only the cases marked `safe_for_prod`) → the batch with its runs. Explicit `case_ids` that do not run there: 409 `case_not_on_env` naming them. `branch` only on a Sandbox (default: the project's default branch; elsewhere 400). A Sandbox that is not available: 412 with the reason. No URL: 412 `env_no_url`. Nothing matches: 412 `nothing_to_run`; with `safe_only`, when every match lacks the mark: 412 `only_unsafe` naming them. A `safe_only` batch answers `skipped_unsafe`, the keys it left out |
| `/evidence/environments/{id}/run` | POST | developer | the CI hook: same as above with this environment; `trigger = api`; on a Sandbox it accepts `branch`. An agent run reaches it only when its octopus-api grant names `evidence_batch_run` (otherwise 403 `run_evidence_scope`); its batch gets `trigger = agent`, `task_id` and `trigger_ref` = the run's task, is forced to `safe_only` when the environment is production (`is_production`, or the project's `release_environment` by name, display name or slug), and takes `branch` only on the Sandbox of a project its task works on (403 `run_branch_scope`) |
| `/evidence/batches` | GET | viewer | recent batches, newest first, `?environment_id=&project_id=&trigger=&ref=&task_id=&collection_id=&where=&limit=`; `ref` matches part of `trigger_ref` (a deploy's is `owner/repo@sha7 · environment`); the answer adds `counts` by kind |
| `/evidence/batches/{id}` | GET | viewer | the batch and its runs, with the Sandbox fields and `sandbox_log` |
| `/evidence/batches/{id}/cancel` | POST | developer | queued runs → canceled; the runner stops after the current one; a Sandbox that is still starting is stopped and torn down |
| `/evidence/runs` | GET | viewer | `?case_id=&environment_id=&batch_id=&status=&limit=` newest first |
| `/evidence/runs/{id}` | GET | viewer | the run with checks, failures, findings, metrics, report and artifact list |
| `/evidence/artifacts/{id}` | GET | viewer | the file, with range support (video seek) |

The Tests screens read project-scoped routes. `{project}` is a project of the
caller's workspace (another workspace's is 404) or `none` for the cases
without a project. A route marked "person" refuses an API key with 403
`person_required`.

| Route | Verb | Role | Does |
|---|---|---|---|
| `/evidence/projects` | GET | viewer | the projects with tests, ordered by what needs attention: library, passing, failing and flaky counts, collections, pending candidates, tasks closed untested, and notices |
| `/evidence/projects/{project}/summary` | GET | viewer | `?mode=library\|tasks`: pass rate, escaped breaks, critical coverage, rows of 14 squares and the failing cases (library); rounds, failing test cases and account needs (tasks) |
| `/evidence/projects/{project}/library` | GET | viewer | `?filter=all\|failing\|archived&q=`: the cases by feature with their result on each environment and their collections |
| `/evidence/projects/{project}/account-requests` | GET | viewer | the test logins blocked runs asked for, by task |
| `/evidence/projects/{project}/features` | GET, POST | viewer, developer | list; create `{name, critical?}` (an API key creates it `proposed` and never critical) |
| `/evidence/features/{id}` | PATCH, DELETE | developer | rename, reorder, `critical`, `status: active` (accepting a proposed feature and `critical` are person-only); delete leaves its cases without a feature |
| `/evidence/projects/{project}/collections` | GET, POST | viewer, developer | list (seeds the default collections the first time, `?tz=` for the nightly one); create `{name, mode?, trigger?, schedule? \| schedule_preset?, schedule_tz?, environment_ids?, case_ids?, on_fail?}` |
| `/evidence/collections/{id}` | GET, PATCH, DELETE | viewer, developer, developer (person) | read with cases; PATCH needs `version` (409 `collection_changed` when stale) and takes any create field; delete keeps the cases |
| `/evidence/collections/{id}/run` | POST | developer | `{environment_ids?}` → one batch per environment ("Run now"); production environments run only the cases marked safe; 412 when there is nowhere to run |
| `/evidence/collections/membership` | POST | developer | `{case_ids, add, remove}` → what was added and removed, the cases each production collection will skip, the updated collections and an `undo` body |
| `/evidence/cases/{case}/page` | GET | viewer | `?environment_id=&run_id=`: everything the case page shows: results by environment, the selected run with its step view and grouped findings, history, origin, collections and the band |
| `/evidence/projects/{project}/candidates` | GET | viewer | `?state=&since=`: candidates grouped by task, newest merge first, with counts |
| `/evidence/candidates/{id}` | GET | viewer | one candidate with its recording, similar cases and proposal |
| `/evidence/candidates/{id}/decide` | POST | developer (person) | `{action, feature_id?, new_feature_name?, collection_ids?, prod_safe?, title?}`; actions `approve`, `add_new`, `merge`, `approve_merged`, `separate`, `discard` |
| `/evidence/candidates/decide` | POST | developer (person) | `{ids, action}` (`approve` or `discard`): each candidate gets the action its suggestion maps to; answers per-id results and a summary |
| `/evidence/candidates/undo` | POST | developer (person) | `{ids}`: undo decisions within 24 hours, unless the case was run or recorded since (409) |
| `/evidence/tasks/{id}/library` | GET | viewer | for each of the task's test cases, its library case (from a candidate, or the one it reuses, with `reuse`) and pending candidate |
| `/evidence/tasks/{id}/library/search` | GET | viewer | library cases of the task's projects ranked by `q` (title words count double), filtered by `feature` (id or name) and `url` (a path their take visits); `limit` 1–50, default 10 |

Errors on batches and runs come in the request's language. When a batch or
run failed for a reason on the runner's side, it carries `error_cause`:
`browser_image`, `runner_start`, `runner_exit`, `deadline`,
`daemon_restarted` or `runner_lost`.

An environment in `GET /evidence/environments`:

```json
{
  "id": "e1", "kind": "project",
  "project_id": "p1", "project_name": "web",
  "project_environment_id": "pe1",
  "name": "staging", "display_name": "Staging",
  "base_url": "https://staging.example.com", "is_production": false,
  "allowed_hosts": [], "secret_names": ["QA_EMAIL"],
  "schedule": "0 7 * * 1-5", "schedule_tz": "Europe/Berlin",
  "schedule_project_id": "", "schedule_tag": "",
  "on_deploy": true, "last_scheduled_at": null,
  "collections": [{"id": "c1", "name": "Smoke", "trigger": "deploy"}],
  "deploy": {"available": true, "repo": "example/web", "environment": "staging"},
  "sandbox": null,
  "can": {
    "run": {"allowed": true}, "record": {"allowed": true},
    "edit": {"allowed": true}, "secrets": {"allowed": true},
    "delete": {"allowed": false, "reason": "delete_on_project"},
    "link": {"allowed": false, "reason": "admin_only"}
  }
}
```

`collections` lists the collections that target the environment. The schedule
fields and `on_deploy` are derived from them for older clients (the first
`schedule` collection's cron and zone; `on_deploy` when a `deploy` collection
targets it) and are never stored.

A `sandbox` row has `name: "sandbox"`, `display_name: ""`, `base_url: ""`,
`deploy: null` and `sandbox: {environment_id, available, reason, port,
default_branch, init_script_url}`. A `standalone` row has `project_id: ""`,
`deploy: null`, `sandbox: null`. The UI shows `display_name || name`.

Runner routes (the runner's key only; it names its batch):

| Route | Verb | Does |
|---|---|---|
| `/evidence/jobs/{batch}/next` | POST | `200 {run: {id, case_key, title}, take, base_url, allowed_hosts, secrets, sandbox, environment: {name, kind}}` or `204` when nothing is left; `base_url` is the batch's |
| `/evidence/jobs/{batch}/runs/{run}/artifacts` | POST | multipart `file` + `kind` → `{id}` |
| `/evidence/jobs/{batch}/runs/{run}/result` | POST | `{status, checks, failures, findings?, metrics?, timeline?, writes?, duration_ms, report_md, error, video_id, take_id, chapters_id, poster_id, shot_ids}`; each check may carry `step` |
| `/evidence/jobs/{batch}/unreachable` | POST | `{error}`: the batch's URL never answered; closes it as an environment failure |

Recording routes (the recording chat's key only):

| Route | Verb | Does |
|---|---|---|
| `/evidence/recording` | GET | the open recording of the caller's chat: `recording`, `case` (key, title, description, steps, expected, has_take), `environment` (id, name, display_name, kind, project_name, is_production, base_url, allowed_hosts, secret names) |
| `/evidence/recording/secrets/{name}` | GET | one test login value, for thulu-browser's `browser_type(secret=…)` |
| `/evidence/recording/decide` | POST | the old name of `/executor/decide`, kept for recording chats |
| `/evidence/recording/take` | PUT | `{take}`: save it as the case's take (`take_source = agent`), close the recording, queue a `recording` batch on its environment → `{case, batch, environment}` |

Executor routes (the run key of a recording chat or of a tester's run, `internal/api/executor_run.go`):

| Route | Verb | Does |
|---|---|---|
| `/executor/decide` | POST | one step's questions, answered by the run's executor: the recording's, else the tester's own. Adds `clicks` (who answered) and `images` (when it wants a picture) |
| `/executor/context` | GET | `{run, kind, clicks, images, recording}`: who clicks for the run and the name thulu-browser keeps a goal's rounds under |
| `/tasks/{id}/executor-decisions` | GET | what testers asked their executors on the task, step by step (`?full=1` adds the newest requests and answers) |

## Running a batch

Queuing a batch starts one runner for it: a pod in the workspace's namespace
(Kubernetes) or a container on the agent network (Docker), from the
thulu-browser image, command `node evidence/job.js`, with `OCTOPUS_API`,
`OCTOPUS_API_KEY` (a run key with agent `evidence:<batch>`, stage `evidence`,
revoked when the runner exits), `EVIDENCE_BATCH_ID` and `OCTOPUS_LOCALE`. The
runner opens the batch's URL once before its first case, retrying for 30 s;
if it never answers, it posts `/evidence/jobs/{batch}/unreachable` and exits,
and the batch closes as an environment failure. Otherwise it asks for the
next run, replays its take with `renderTake` against the batch's URL with the
environment's secrets, uploads the video, take, chapters, poster and
captures, posts the result, and asks again until it gets `204`. When the
runner exits, any run still queued or running becomes `error` and the batch
closes. A batch has 2 hours. At most `OCTOPUS_EVIDENCE_MAX_RUNNERS` (default
2) runners per workspace; further batches wait queued. Side-effect steps run
only when the take allows them (`allow_side_effects` is never set by the
runner): a take recorded with `changes_data` is refused with `error`.

Every batch freezes its URL when it is queued; an environment with no URL
cannot be queued (412 `env_no_url`). Each run copies the take, so recording a
case again does not change a replay already queued.

The runner gets the per-run browser's isolation: uid 1000, read-only root,
scratch `/tmp` and `/dev/shm`, the browser's memory and CPU limits; in Docker
also every capability dropped and `no-new-privileges`. In Kubernetes it gets
the tenant NetworkPolicy: with egress `open` it reaches public addresses on
TCP 443 only, so an `http://` environment needs the egress allowlist. In
Docker the container joins the agent network.

A daemon that restarts closes the batches its predecessor left running (their
runner keys and watches died with it), removes their runners, and tears down
the Sandboxes they used.

### Sandbox batches

A Sandbox batch takes a runner slot like any other, then brings the Sandbox
up before the runner starts. The batch shows the phase while it starts:
`room` (waiting for a free sandbox; retried every 15 s for up to 20 minutes),
`source` (fetching and copying the branch), `tools`, `setup` and `start` (the
init script). Bringing it up has 75 minutes. Once the app answers, the batch
stores the preview URL and the commit, and the runner's 2 hours start.

The Sandbox counts against the workspace's sandbox concurrency limit like a
task's, and in Kubernetes both its pod and the runner's count against the
tenant's ResourceQuota. The idle sweep (`sandbox.idle_evict_seconds`) never
evicts it: the runner tests the app over its preview URL, which does not
count as activity. In Kubernetes the runner pod carries the sandbox's root
label, which the sandbox's preview policies already admit; in Docker the
runner and the sandbox share the agent network.

A Sandbox that does not come up is not a case failure. The batch's queued
runs become `canceled`, the batch `error` ("Couldn't bring the environment
up: …"), `sandbox_status = failed`, and case statuses do not move. The reason
is stored as a code with its variables and read in the request's language:
`no_room`, `branch_not_found`, `source_failed`, `launch_failed`,
`no_init_script`, `tools_failed`, `setup_failed`, `start_failed` (with the
script's exit code), `ready_timeout`, `no_preview_port`, `params_missing` (a
required init script parameter has no default), `unavailable`, `restarted`
(the daemon restarted while it started), `unreachable` (the runner could not
open the URL) and `error`. A batch on any other environment whose runner
reports `unreachable` closes the same way, without the Sandbox fields.

## Collections

A collection is what runs, where and when. Each project gets two the first
time its collections are listed: "Smoke" (`pick`, no cases yet, runs on every
project environment after a deploy, opens a task when it fails) and "Full
nightly run" (es: the catalog's `evidence.collections.default_nightly`) (`all`, every night at 03:00 in the browser's zone,
no environment yet, opens a task when it fails). Deleting them does not bring
them back.

`mode: pick` runs the collection's cases; `mode: all` runs every library case
of the project. Library and archived cases can join; a case with no project
can join any project's collection. A production environment (its own flag,
or the project's `release_environment`) runs only the cases marked
`safe_for_prod`; the membership answer names the cases a production
collection will skip.

Triggers:

- `manual`: only "Run now" (`POST /evidence/collections/{id}/run`).
- `schedule`: a 5-field cron or a preset (`daily`, `weekdays`, `mondays` at
  `HH:MM`) in `schedule_tz`. The minute tick fires it once per due slot on
  each of its environments; a daemon that was down fires once, not once per
  missed slot. A scheduled collection with no environment does not fire.
- `deploy`: GitHub `deployment_status` (state `success`) on the App webhook
  fires every `deploy` collection whose environments include the project
  environment that matches the deployment (its name equals the GitHub name
  lowercased with spaces and underscores turned into `-`, or its display name
  equals it ignoring case), for repositories of projects in the workspace that
  claimed the App installation. The App must be subscribed to
  `deployment_status`. Teams that deploy without GitHub deployments call
  `POST /evidence/environments/{id}/run` from their CI.
- `task` is refused (400): task-time runs are the agent's job.

`on_fail: task` opens one task per collection and environment when a batch
has failures (title "<collection> fails on <environment>", tag `tests`) and adds a note to it on later failures while it stays open;
`warn` only shows the failure on the Tests screens.

Every change bumps `version`; a PATCH with an older `version` gets 409
`collection_changed`, so two people editing the same collection do not
overwrite each other.

Migration 7 turned each environment schedule into a `schedule` collection
(`pick` with the tagged cases when it had a tag, else `all`) and each
project's `on_deploy` environments into one `deploy` collection, and filled
`evidence_case_results` from past runs. Old runs keep their status.

## Candidates

When a task's code is merged in every project (the merge hook) or the task
reaches a terminal stage, Thulu proposes its test cases for the library. It
runs once per task (idempotent: a test case never gets two candidates) and
classifies each test case from its runs:

- the latest verdict is `fail`, or a `fail` was later waived: no candidate;
- the latest is `pass` with a take: suggestion `add`, and the take is copied
  into a staging case (`C-<n>`);
- `pass` without a take, `blocked` or only waived: suggestion `blocked`.

A test case with `reuse: library` gets no candidate. One with `reuse: extend`
suggests `merge` into its library case (reason `extends_library`). The take of
a run that checked several cases is cut per case: the steps up to that case's
last `verify` (and the shots after it), without the other cases' verifies. The
case's `preconditions` go into the staging case's description as a
`Preconditions:` line.

Duplicates are found by step signature (each step's kind and target, URLs as
paths, case and spacing ignored) with a similarity of 0.85 or more: the same
steps as a library case suggest `merge` into it; two candidates of one task
with the same steps suggest `add_merged` for one and `discard` for the other;
the same steps as another task's pending candidate suggest `discard`.

A candidate with a take is verified on main: once the task is merged, a batch
on the project's Sandbox at the default branch replays it twice
(`main_result` `pass` when both pass). No Sandbox, a task not merged or a
Sandbox that fails leaves `main_result = not_run` with the reason.

A person decides (developer or above, never an API key): `approve` / `add_new`
saves the staging case to the library as `EV-<n>` with the chosen feature and
collections; `merge` replaces a library case's take (its `safe_for_prod` mark
is cleared unless the person sets it again); `approve_merged` joins the
checks of a pair into one case and `separate` saves both; `discard` drops it.
A decision can be undone for 24 hours, unless the case was run or recorded
since. A pending candidate expires after 30 days and its staging case and
files are deleted.

## Shared flows

A flow is a run of steps several library cases share (log in, add to cart),
stored once per project in `evidence_flows` with every version in
`evidence_flow_versions`. A take calls one with
`{"kind": "use", "flow": "login", "params": {"email": "..."}}`; the batch
runner and a recording get the project's active flows (`library` in
`POST /evidence/jobs/{batch}/next` and in `GET /evidence/recording`) and
compile the take against them, so an edit to a flow reaches every case that
calls it on its next run.

- Every edit (`PATCH /evidence/flows/{id}`) saves a new version; the name never
  changes, because takes call the flow by it. `GET /evidence/flows/{id}/versions`
  lists them, newest first. `used_by` lists the library cases that call it.
- A flow can say the page it needs (`start_path`, a template such as
  `/products/:id`: a segment written `:name`, `{name}` or `*` is any one
  segment). The runner checks the page before playing the flow; on another
  page the run stops with a failure of kind `precondition` and the outcome
  `not_run` with cause `not_applicable`: the case says nothing about this
  environment or account, and it does not count as a failure.
- Thulu proposes flows by rule, with no model: a run of at least two signed
  steps (the same signature as duplicates use) that two or more library cases
  share, in order, that no other flow already covers. The longest and most
  shared go first, up to 10. Fill values that differ between the cases become
  parameters, named after the field. The name comes from the first page and
  the last click (`login-sign-in`), with `-2` on a clash. Proposals are
  recomputed after a candidate enters the library and on
  `POST /evidence/projects/{project}/flows/induce`; a discarded proposal is not
  proposed again.
- A proposal reaches every case of the project once shared, so only a person
  decides (`POST /evidence/flows/{id}/decide` with `approve`), and the review
  shows how many cases repeat it (`seen_in`).

Inside a take, thulu-browser's `evidence_flows` lists the flows that apply on
the current page and `evidence_use_flow` plays one and keeps a single `use`
step. A tester's brief lists the project's flows. Tests → Flows shows the
proposals and the shared flows, with the cases that call each one and its
versions.

`evidence_replay` plays a library case into the take in progress, step by
step, and stops at the first step or check that fails (or, with `until`, once
the page matches a path template). On a failure it answers the page as it is
now and the steps left: a tester working a `reuse: extend` case does only the
failed step the way the app has it now and resumes with `from`, at most three
times per case and take. A `reuse: new` case starts where a library case
already gets (the map's `map_screen` names the cases and accounts that reach a
page) with `until`, so only the new part is explored. `as_case` credits the
case's checks to the task's test case when the take is published.

## Project map

Each replay reports the pages it went through (`pages` in the run result):
the URL, the title and a fingerprint of the page's structure (visible
headings, landmarks, controls and `data-testid`s, never their text), recorded
only when the URL or the fingerprint changes, with the step that led there.
The daemon folds them into one map per project:

- `evidence_screens`: one row per page template (`/orders/:id`, the same
  rule as flows' `start_path`) and fingerprint. Two fingerprints on one path
  are two variants of that page: an admin and a buyer, a tenant with a
  feature on, a new version.
- `evidence_screen_sightings`: where each variant was seen, one row per
  environment, test account and case, keeping the newest run's version
  (`branch@commit`) and date. The account comes from the take's secrets,
  including those of the flows it calls.
- `evidence_screen_moves`: the step that took a replay from one screen to
  another, with how many times it did.

Readings take a context, an environment and optionally an account. Each page
then says `verified` or `not_verified` there: a page seen only in another
environment or with another account may look or behave otherwise, and an
agent should not assume it.

| Route (also under `/evidence/tasks/{id}/map`, for the task's first project) | Answer |
|---|---|
| `GET /evidence/projects/{project}/map?environment=&account=` | pages with variants, cases, environments and `here`; `places` lists the environments and accounts seen |
| `GET .../map/screen?path=` | one page (any URL, read as its template): variants, sightings, moves in and out, cases, flows that start on it |
| `GET .../map/route?from=&to=` | the shortest recorded chain of steps between two pages, or `found: false` |
| `GET .../map/coverage?environment=&account=` | pages not verified in the context, not seen in 30 days, or reached by one case only |

A map that fails to record does not fail the run: the result is stored first
and the error goes to the log. octopus-api exposes the four readings as
`map_overview`, `map_screen`, `map_route` and `map_coverage`; Tests → Map
shows them with environment and account filters and a route finder.

## Recording

`POST /evidence/cases/{case}/record` opens a chat (title "Record EV-3 · …")
with the chosen agent and posts the instructions as the first message. With
no agent given, Thulu picks the first agent with the chat stage that has a
model credential and a chat prompt, preferring one whose chat stage already
has thulu-browser. It checks the credential and the chat prompt before
opening the chat (412 when either is missing). The chat gets thulu-browser
and the `octopus-evidence-library` system skill whatever its stage grants.
The agent explores the environment, films the flow live with
`evidence_start` … `evidence_finish`, checks with `evidence_verify` (with
`check` + `target`, so replays measure), types test logins with
`browser_type(secret="NAME")` (thulu-browser fetches the value from
`/evidence/recording/secrets/NAME`; the model never sees it), and saves with
`evidence_save_case`, which sends the take to `PUT /evidence/recording/take`.
Saving queues a first run on the same environment, so the person sees the
replay pass (or not) without asking.

Recording works on `project` and `standalone` environments with a URL that
the case runs on. The values behind `secret` are test accounts: the recording
run's key can read them, so the UI asks for test credentials only.

A task run reads, by the same route, the test accounts linked to its
project's Sandbox, and the brief lists them by name under "Test accounts on
the Sandbox": the run tests its own branch there, and linking an account to
the Sandbox is the person's decision. An account linked only to staging or
production still needs "Access given" in that task. thulu-browser refuses
text typed into a password field unless it comes by `secret`, or with
`made_up: true` for an invented value such as a wrong-password case, so a
password does not land in a take as text.

## Web

`/tests/` is built for people who do not read code:

- **Projects**: the landing lists the projects with tests in their tasks or
  in the library, the ones that need attention first, each with its pass
  count, library size and what needs attention (a failing case, candidates to
  review, flaky cases, tasks closed untested). "No project" holds the cases
  and collections that belong to none.
- Each project (`/tests/?project=<p>`) has eight tabs: **Summary**, **Library**,
  **Collections**, **To review**, **Flows**, **Map**, **Runs**, and
  **Environments and accounts**
  (`&tab=summary|library|collections|review|flows|map|runs|envs`).
- **Summary**: the 30-day pass rate of the project's library runs, breakages
  stopped before merge against those that reached an environment, critical
  features with cases, the runs of each collection on each environment, what
  does not pass now and what to do next. A project with no library shows its
  tasks' test rounds instead.
- **Library**: cases grouped by feature, with search (accents ignored),
  filters (all, not passing, archived), "New feature" and "New case". Picking
  cases opens a bar to add them to collections or run them now. A case
  (`#case-EV-14`) opens its page: where it runs, its collections and test
  account, its latest result per environment, the last 20 runs, the video
  beside the steps with their checks (each step or check seeks the video),
  and the technical details folded.
- **Collections**: see Collections. Each card edits its cases, environments,
  trigger and what a failure does.
- **To review**: the pending candidates, with the comparison against a
  duplicate and the decision (see Candidates). A decision can be undone from
  the toast.
- **Runs**: the batches, filtered by environment, collection or task branch.
- **Flows**: the proposed and shared flows (see Shared flows).
- **Map**: the project's pages (see Project map).
- **Environments and accounts**: the same environments as the project page,
  with allowed hosts, and the test accounts linked to them (see Test accounts). Schedules live in
  collections. Controls the caller cannot use are disabled with the reason
  from `can`.

The project page's Environments tab shows each environment's testing summary
with a link to edit it in Tests
(`/tests/?project=<p>&tab=envs&env=<id>`), and a display name field. Old
`/evidence/?tab=…` and `/qa/` links land on the matching tab.

## New case and the live view

Tests → Library → "New case" (`/tests/?project=<p>#new`) builds a library case with an agent
while the person watches. The pre-screen asks what to check (up to 4000 characters), who records
it, the environment (sandboxes are left out; a production one shows a warning) and a test account. An
account is a set of the environment's secret names: the project's account requests enabled on that
environment, then the remaining secrets grouped by the prefix before the last `_` (`QA_EMAIL` +
`QA_PASSWORD` → `QA`). Links from a task test case add `from_task` + `from_tc` and prefill the text;
a link under a feature adds `feature`.

"Start the test" calls `POST /evidence/recordings`. The daemon creates a draft case (`state=draft`, key
`D-<8 hex>`), a personal chat with the tester, a recording row
with `mode=new`, and posts the brief (`meta.brief=evidence_new_case`). The view moves to
`#new:<recording>`, which survives leaving: the pre-screen offers "Go on with …" for the
caller's open ones (`GET /evidence/recordings?project_id=<p>&status=open`).

A recording has two actors. The tester is an agent marked as Tester in `/agents/`: it plans the
checks, looks at the result and settles doubts. The executor answers each click and is one of three:
the tester itself, a model of any connected engine, or a decision model. How a model is reached is in
[engines.md](engines.md#as-a-recordings-executor). The first recording of a project starts with the
executor the tester has in its settings; after that the last pair used comes first, per person and
project (preference `tests.crew`). The person can change the executor during the recording.

The screen is the browser, one mark per step under it and one bar. The bar says what is happening,
takes a message for the tester (sent as `steer` during a turn) and turns into the question when the
executor is not sure: the candidates are numbered on the page and either the person or the tester
picks, whoever answers first (`POST /chats/{id}/browser/answer`). "Pause and point at something on the page" names the control under
the pointer (`POST /chats/{id}/browser/point`) and puts it in the message,
with the card or row it is in when several share the name. Pointing pauses the recording first; the
message, or letting go without writing, makes it go on. The message goes to the tester, never straight
to the executor, which only knows the goals the tester passes it; only the answer to an executor's own
doubt reaches it directly. "Pause" cancels the turn
and, before that, tells the browser to stop (`/live/hold`): no click starts after it, though the agent
takes a few seconds to end. The script and the whole
conversation open in a side panel. The browser reads
`GET /chats/{id}/browser/live`, a server-sent stream the daemon relays from thulu-browser's
`/live` with the chat's own run key: JPEG frames, `nav`, `activity` (with the target box outside a
take), and the take's `step_start`, `step`, `check` and `step_dropped`. On Kubernetes per-run
runtimes the daemon reaches the pod's thulu-browser through the exec agent's `GET /browser/live`;
per-run Docker runtimes have no browser to show (`unavailable` with `per_run_docker`). Every
refusal arrives as one `unavailable` event with a code and a message. The script rebuilds the
take from those events and, once the case has a saved take, reads the case page instead.

The agent saves with `evidence_save_case(take_id, feature, wait)`. `PUT /evidence/recording/take`
on a `mode=new` recording keeps it open, renames the draft from the take, stores the proposed
feature name and the replay's batch id, and queues the replay without the agent. The view polls
`GET /evidence/recordings/{id}` every 3 s while that replay runs, and follows it on
`GET /evidence/batches/{id}/live`: frames, `nav`, `film`, `film_step` (with `at`, the take step),
`film_result` (`at`, `ok`, and every result so far for a viewer who arrives late) and
`film_waiting` (a step still waiting after 4 s). The script lines carry their `take_steps`, so each
one turns green or red as its step ends. A replay stops at the first action that fails (a click, a
fill, a wait): what follows would only wait for a page that is not there; a failed check goes on.
After each action the replay waits for the page's own requests to end, at most 8 s. A request
open over 3 s (a poll held open, a call that hangs) stops counting, and so does every later one to
the same address in that run, with one note per address; audio and video that keep streaming never
count. Readiness for the next action is Playwright's: its target visible, still, on top and enabled.
When that target cannot take a click and the click before it changed no page and sent no POST,
PUT, PATCH or DELETE (a player's open button pressed while the audio still loads), that click is
made once more, with a note. While recording, a step that takes the page to a host outside the environment's `allowed_hosts`
tells the agent, once per host, that the replay will stop there. When it passed and started after
the last take (`can_save.code=ok`), the save section proposes a feature, whether the case also runs
on production (`evidence.ProdSafe` over the HTTP writes the replay sent) and the collections that
take it. `POST /evidence/recordings/{id}/save` is for a signed-in person: it moves the draft to the
library (the `EV-n` key comes with it), sets the feature and `safe_for_prod`, adds it to the picked
collections (a failure there comes back in `warnings`), closes the recording and resolves a
"No recording" candidate of the same task test case. "Close" on a case with something filmed asks
whether to discard it: `DELETE /evidence/recordings/{id}` cancels the turn and deletes the draft and
its chat.
