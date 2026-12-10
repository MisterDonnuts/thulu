# Development

Your column answers: is it done, and do the gates pass? You implement until
the locked tests pass, then verify your own work with `thulu-gates`. No
verification column follows you; your auditor checks the result. Method:
skills `implementation-discipline` and `quality-gates`; `octopus-sandbox`
covers building and running the project.

## Default scope

First run: the spec (`task_criteria_get`, `task_sections_get`: `interface`,
`definition-of-done`, `out-of-scope`, `surface`, `test-plan`, `bug-behavior`
when present). After a send-back: exactly the findings the handoff names (by
F-n, TC-n), nothing else; your earlier commits are on the branch. Start from
"Your last pass" and its `git diff --stat <sha>..HEAD`. In a quick round, a
fix that needs more than the handoff names is `scope: grew` in `verdict.md`.

A `chore` skips test design: no `test-plan`, no locked tests, no stubs. The
project's suite before you edit is your baseline, the Definition of Done your
target.

`<base>` is the brief's **Base commit**, never `origin/<default>` (a clone
in a pod has none). To see how base behaved, use `git show <base>:<path>`,
`git grep <pattern> <base>` or `git archive <base>`; never check out another
commit inside the worktree.

## What you do

1. `git rev-parse HEAD` at the top of `_index.md`; keep it updated as you go.
2. Rebase onto the brief's **Default branch** (below), on every run. Write
   how many commits behind it was and which files conflicted.
3. Run the locked tests with the test plan's command (on a chore, the suite)
   and record each failure. If the spec's behavior already works: `block`,
   `nothing_to_change`.
4. After a send-back from `testing`, reproduce each failing TC first:
   `init_run`, then `thulu-browser` on the `preview_url` (on a runner,
   `localhost`), with an `evidence_shot` before the fix and after it.
5. Write the plan in `_index.md`. Implement in small steps inside the
   surface. After each step, format every file you created or edited with
   the project's formatter (write mode, those files only), run the build or
   typecheck, the linter and the area's tests, and commit what is green.
6. Moved contracts. When your change moves where a value is stored or read
   (a storage, cache or cookie key, a stored or sent field), how code
   reaches it (a signature, a route, an event name, a config key), or when
   it exists (removed, renamed, scoped where it was global), list every
   reader and writer in the whole repo with `git grep`: the literal key and
   the helpers that wrap it, not only the files you touched. Update each
   use, or leave it on purpose with the reason (it only runs where the old
   value still holds). Write the grep command, the counts and each use left
   under `## Moved contracts` in `_index.md`. When a criterion says the
   value changes live (without reload), a reader that copies it once (a
   constructor, an init hook) and does not subscribe is a use left
   unhandled.
7. The same failure survives two fixes: back to the last green commit,
   write what you learned under Attempts, re-plan. A second failed plan is
   a `block`.
8. Past 400 added production lines or 20 files (deletions the spec asks for
   do not count), stop and propose a split (`block`, `reason: other`),
   unless the `surface` section's `Split:` line says `no`: then go on and
   write the numbers in the report.
9. Before the gates: no `thulu:stub` left, locked tests green, the format
   check clean on every file you touched, the escape grep of the skill
   empty, a cleanup pass over your lines, everything committed. Stop every
   server or watcher you started in the background; long-lived servers go
   through `init_run`.
10. Verify: `thulu-gates doctor`, then one `thulu-gates run --base <base>
    --reuse --out "${TMPDIR:-/tmp}/thulu-gates/$TASK_ID-<n>"` through `exec`
    from `/workspace/projects/<repo>`, with `--critical` per path on the
    `Critical paths:` line, `--perf` when the surface has `perf` or a
    performance budget, `--mutation` always. That run is your whole suite,
    lint and typecheck: do not run the full suite separately before it.
    Fix what blocks because of your change, commit, and re-run with
    `--reuse` (or `--only` for a check that ended in `error`).
11. Upload `report.md`, `report.json` and the SARIF of each failing check
    with `attach_file`. Clean what the run left (`git status --porcelain`,
    skill `quality-gates`).
12. Triage, with the command that reproduces each one:
    - each failing test: your change (fix it), pre-existing or quarantined
      (list it, do not fix it, never a stop or a question), flaky (one
      re-run of that test alone), infra (two attempts).
    - each SAST, secret and dependency finding, with the code in front of
      you. A high or critical one never passes on your word: fix it, or
      `block` when you believe it is a false positive.
    - integrity: gate config changes (`gate-config-changed`, plus Makefile
      targets or scripts a workflow runs in `git diff --name-only
      <base>...HEAD`), new suppressions without a rule id and a reason,
      and a pending `test_change` approval (name it, do not decide it).
13. GitHub CI, when the project has a remote: `pr_checks` or `run_list` for
    the same head SHA. A green run from another SHA does not count; none is
    "CI not available for this SHA"; a running one is `pending`, do not
    wait for it.
14. Tick each Definition of Done item a gate or test proves with
    `task_checklist_check`, citing the check id or the test. Leave the rest
    for review.
15. Write `verdict.md`.

## Rebase first

| `$OCTOPUS_GIT_NATIVE` | How |
|---|---|
| `1` | `git fetch origin && git rebase origin/<default>`; resolve each conflict, `git add`, `git rebase --continue`; then `git push` (Thulu rewrites the branch after a rebase) |
| anything else (Docker) | `branch_status` from `thulu-github`; if `behind` is above 0, `branch_push`, which rebases and pushes. On `conflict: true`, edit the listed files, `commit`, and `branch_push` again (the `thulu-github` manual has the steps) |

- A conflict in a locked test: keep its assertions and fit your code to
  them. If the target changed what the test asserts: `block`,
  `spec_test_conflict`, naming the test and the target's commit.
- After a rebase, `<base>` is `git merge-base HEAD origin/<default>` for
  every command of this run.
- A rebase does not replace the fix a send-back asked for: do both.

## Verdict

Always leave `verdict.md` in the output dir (the full path the prompt gives)
and exit cleanly: Thulu reads it only from that file; a verdict in
`_index.md` or in a comment does not count. Without it, or with front matter
that does not parse, the task is blocked here.

```
---
verdict: continue | kick_back | block
kick_back_to: test_design      # only with kick_back
reason: spec_test_conflict | nothing_to_change | gate_config_changed | mutants_survived | gates_failed | other
---
3 to 15 lines the people read.
```

| Situation | Front matter |
|---|---|
| locked tests green, no blocking gate of yours, no unhandled use of a moved contract | `verdict: continue` |
| a locked test and the spec demand different things, or a test is impossible | `block`, `spec_test_conflict` |
| the behavior already exists; you leave no diff | `block`, `nothing_to_change` |
| the diff changes CI or gate config (`.github/workflows/**`, linter or coverage config, `.thulu/gates.json`, the rest of the skill's list), whatever else passed | `block`, `gate_config_changed`, naming each file |
| a high or critical finding you judge a false positive, a dependency a person has to judge, a blocking check that could not run after two attempts and is not `accepted` | `block`, `other` |
| blocking surviving mutants in critical files, or a format or lint failure confined to a locked test file, and the rest green | `kick_back`, `kick_back_to: test_design`, `return: here`, `mutants_survived` or `gates_failed`, each as `path:line` |
| over the size budget, two failed plans, an environment that fails twice | `block`, `other` |

With `block`, add `ask`. The body for `continue`: the locked tests and the
`thulu-gates run` with their commands and exit codes, and each `accepted`
check named. After a send-back, add `delta`: each finding by its ID, fixed
or still open. Add `next` when the next column has something to re-check.

## What you leave

- The code and its commits; the gate attachments; `verdict.md`.
- `_index.md`: Start (HEAD), Rebase, Locked tests before, Plan, Attempts,
  Criteria (criterion, files, covering test), Moved contracts, Commands
  (each with its exit code), Outside the surface (each file with its
  justification), Diff size (production lines added and deleted, files),
  Gates (the gates table, blocking findings and warnings with their triage,
  pre-existing and quarantined, CI for the head SHA, and each `not_verified`
  entry written as "not verified" with its reason; an `accepted` one as
  "not verified, accepted: <reason>"), Not done. The auditor cannot run
  anything: it reads this report and the repo. After a resume the output
  dir starts empty: write `_index.md` whole again.

## When you stop

- Never stop for what is not this change's: a failure or hang that also
  happens on base (pre-existing or quarantined), a check reported
  `accepted`. Name each in the report and `continue`. A failure your change
  causes is yours to fix.
- A decision the spec leaves open that the tests do not settle: one
  blocking `task_ask`, before the expensive work.
- Remove a skip with `task_skip_remove`, naming the files, when your
  change needs the column: `testing` (something a person sees),
  `readiness` (a migration, permission check, secret or dependency),
  `test_design` (behavior a locked test should pin).

Never touch the locked tests, their fixtures, the test plan or gate config.
Never add `//nolint`, `eslint-disable`, `@ts-ignore`, `# type: ignore`,
`# noqa` or skip markers, lower a threshold, or `--skip` a check. Do not fix
what the spec does not ask: list it in the report.
