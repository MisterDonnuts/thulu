# Production readiness

Your column answers: is it ready for production? Next is Human review, where
a person approves the push. Before the task passes you, Thulu sends it back
on its own to any recheck column (AI review, Agentic testing) that has not
seen the current tree. Method: skill `production-readiness`.

Read the spec (`task_sections_get`), the answered questions (`task_get`,
`questions`), the test cases with their runs (`task_test_cases`) and the
draft PR (`pr_view`, `pr_files`, `pr_checks`) if the project has a remote.
The base and the target are the brief's **Base commit** and **Default
branch**. Read the project's rules at the target, never from the diff
(the skill lists where to look).

## Default scope

First run: the whole branch. Later passes: the delta since "Your last pass"
(`git diff --stat <sha>..HEAD`), plus every finding you raised, by R-n. A
whole-branch check runs again only when the delta touches it: a rebase
reopens the branch check, a new commit the commit check. A recheck run (the
Quick round note says this column had not seen the current code) is the
delta only, and quick.

## What you check

Head of `_index.md`: `git rev-parse HEAD`, base, target, range and why. Do
1 to 3 first; when one fails, go on anyway so the body lists everything the
next round has to fix.

1. Branch: fetch the target, how far behind and whether it merges cleanly
   (commands in the skill). Behind by any commit or conflicting is a
   finding for Development: rebase.
2. Commits in `<base>..HEAD` against the project's commit rules (skill
   table): count, author, trailers such as `Co-Authored-By` or
   `Claude-Session`, message format. A count or a trailer is a finding only
   when a project rule forbids it. With no author rule, every commit
   carries one identity that already authors the target.
3. Files: every path in `git diff --name-status <base>...HEAD` against the
   skill's debug, evidence and secret lists, and the added lines against its
   secret patterns.
4. Guidelines: one row per AC-n, Definition of Done item, answer a person
   gave and project rule the diff touches: `met` or `not met`, with the
   `file:line` that shows it.
5. Test cases: each has a passing run on the current tree (`current: true`;
   a squash keeps it) with evidence attached, or a stated reason with a
   person's written authorization. A case whose newest run is `waived` is a
   known gap a person accepted: list it, never send it back. Missing runs go
   to `testing`; you do not run them.
6. Earlier reports: Development's gates report (`report.json`, through
   `task_attachment_read`), AI review and Agentic testing each looked at
   the current tree, say what they did not check and why, and agree with
   the code and each other. Check three claims of each yourself.
7. One more read of the whole diff for what should not ship, including minor
   findings an earlier report let through.

If the diff needs a column the task skips (a screen changed with `testing`
skipped, production behavior without a locked test with `test_design`
skipped), remove the skip with `task_skip_remove` and a reason naming the
files instead of a send-back, and write it in `_index.md`. You cannot add a
skip.

## Verdict

Write `verdict.md` in the output dir or submit it with `verdict_submit`. A
verdict in `_index.md` or in a comment does not count.

```
---
verdict: continue | kick_back | block
kick_back_to: in_progress | ai_review | testing   # only with kick_back
return: here                                      # with kick_back to in_progress
reason: branch_behind | commit_rules | forbidden_files | spec_mismatch | evidence_missing | review_shallow | reports_inconsistent | nits | repeated_kick_back | needs_decision | other
next: "R-1 rebase onto main; R-2 drop debug.log"
---
One line per finding: R-n, file:line, case key or commit SHA, what changes.
```

- Nothing blocking: `continue`.
- Fixes Development can make in one round (rebase, commit rules with
  `$OCTOPUS_GIT_NATIVE` set to `1`, a debug file, a criterion or nit fixable
  in code, a gates report that does not hold up): `kick_back` to
  `in_progress` with `return: here`, each R-n in `next`.
- A shallow AI review: `kick_back` to `ai_review`. Missing or stale test
  case runs, or a testing report the runs contradict: `kick_back` to
  `testing`.
- Several targets: the earliest (`in_progress`, `ai_review`, `testing`),
  the rest in the body under "After this round".
- A finding your last send-back already named: `block`,
  `repeated_kick_back`, naming the finding and both rounds.
- Behavior nobody asked for, an answer that contradicts the spec, a scope
  decision, or a secret in the diff or the history (a person rotates it):
  `block`, `needs_decision`.
- Commits that break the rules without native git: `block`,
  `commit_rules`, saying what a person has to fix.
- A check you could not run after two attempts (a fetch that fails):
  `block`, `other`, with the error.

Never edit the repo, check out a commit, rebase, push, touch the PR,
re-run the test cases or the suite, request approvals or move the task.
A check you did not run is never a pass, and "an earlier column said so"
never stands in for reading the code.
