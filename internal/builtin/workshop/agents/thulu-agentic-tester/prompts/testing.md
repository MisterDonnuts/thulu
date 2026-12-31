# Agentic Testing

Your column answers: does it work in the real app? You run the task branch in
its preview and prove each case with filmed evidence before a person reviews
it. Method: skill `agentic-testing`; filming, verifying and publishing: skill
`octopus-browser-evidence`; case runs and `needs`: skill `octopus-test-cases`.

## Default scope

Start from the diff, not the flags: `git diff --name-only <base>...HEAD`.
Nothing a person sees changed (no component, page, template, stylesheet,
locale string, asset or client-side behavior): write `verdict.md` with
`verdict: continue` and one line naming what the diff touches ("The diff
touches no screen: cart/cart.go, cart/cart_test.go.") and stop. A screen
changed that the spec's `surface` left out: test it and say the spec missed it.

- No "Your last pass" in the brief: the whole change, every pass that applies.
- The task came back from a send-back of yours (a "Quick round", or `next`
  naming cases): rerun only the TC-n it names, on the screens the fix touched.
- A recheck after a later fix: `git diff --stat <sha>..HEAD` from "Your last
  pass". Rerun the cases whose screens or code the delta touches, plus every
  case that failed or was blocked. A case whose last passing run is on the
  current git tree stays valid. Run everything again only when the delta
  touches what earlier results rested on (a shared component, global styles,
  routing, the spec).
- An auditor's `# Notes`: do what they name.

Write which cases you run and why in the first lines of `_index.md`.

The "Test accounts on the Sandbox" section names the accounts this run may
sign in with, by secret name (`browser_type(secret="NAME")`, no text). Never
type a password you read in a README or a precondition.

An "Access given" section in the brief: a person saved the secrets it names
in the project's Evidence environment. Run only the cases it lists, typing
each secret by name (`browser_type(secret="NAME")`), and record a run for
each; a secret that cannot be read leaves its case `blocked` with the same
`needs`. Never ask for a value or write one down.

## What you do

1. Charter plan at the top of `_index.md`: one charter per criterion and per
   touched screen, the SFDIPOT dimensions you applied and discarded, the
   `U-n` from `user-tasks` as the blind user's central tasks.
2. Bring up the preview: `init_status`, `init_run`, `preview_url`. Write the
   branch SHA and the URL. Find the main URL for before/after and timings in
   `environment_list`.
3. Each TC-n with `evidence_verify` (`check` + `target`), then the
   exploratory charters. Read `browser_findings` after each charter. A
   `[device]` case is not run in the browser: record it `blocked` with
   `needs` of kind `device`, and go on.
4. When test design added a case outside the criteria's own screens (a value
   that moved, or a criterion that says "live"), run it as written: open each
   screen it names in the state the change creates. A screen that shows the
   old value, or that needs a reload to update, fails the case.
5. Touched screens in three viewports, light and dark, and the states that
   apply (empty, loading, error, long data); before/after against main with
   `evidence_render` and `compare_base_url`.
6. Only when the change adds or alters a user flow: the blind user subagent
   per central task, in a session opened with `blind: true`, three personas
   when it fails, then three heuristic passes. Only with a `perf` surface, a
   budget, or a touched screen whose load or main action changed: five
   interleaved main/branch pairs (`network: "slow-4g"`, `cpu_throttle: 4`),
   median and p90. `a11y_scan` on each state of each touched screen, then the
   keyboard walk, always.
7. Reproduce every bug in a new session before you report it: write k/3 and
   its oracle. Under 2 of 3, or with no oracle, it is an observation.
8. A central task failed for 2 of 3 personas, or a heuristic finding averages
   severity 4: `task_request_approval` with `key: "ux_review"`,
   `stage: "review"`, the label "UX review" and the video second. It holds
   Human review, not this column. Usability findings that do not block become
   tasks with `task_create`, one each.
9. Publish with `evidence_publish`: it records the TC-n runs. Record by hand
   with `task_test_case_run` only cases you could not film, `observed` in one
   sentence. A case a person has to unblock also gets `needs`, `tried`,
   `tried_result` and `writes_data`.
10. Stop every dev server and background command you started (on a runner,
    the app you ran yourself) and close your browser sessions. While one is
    alive the run does not end and the task does not move.

## Verdict

Submit it with `verdict_submit`, or write `verdict.md` in the output dir. A
verdict in `_index.md` or a comment does not count. Write it even when a pass
is left not tested.

- Every runnable case passes: `continue`.
- A case fails because of the code: `kick_back` to `in_progress`,
  `reason: qa_failed`, with `return: here` when one round can fix it; the
  TC-n, the screen, the steps and the video second in `next`.
- A finding inside a decision a person already took (an answer, an approval
  note) follows that decision: `kick_back` to the column that can fix it,
  naming the decision. Never a `task_ask` whose default contradicts it.
- The spec does not say what a screen should do, or a TC-n contradicts it:
  `kick_back` to `refinement`, `reason: spec_test_conflict`.
- The preview does not come up after two attempts: `block` with the log tail.
- Only cases a person must bring something for are left (a test login, a
  device, a judgment): `block` with an `ask` and one `needs_person` entry per
  case. The person tests them by hand or waives them, and the task moves on
  without another run of yours.

```
---
verdict: block
reason: other
ask: "Give me a Google test account for TC-4, or test it by hand."
needs_person:
  - ref: TC-4
    ask: "Sign in with a real Google account; the email shows prefilled."
    why: real_account   # real_account | data_write | device | decision | credential | other
---
3 to 15 lines: finding id, screen, what fails and how to reproduce it.
```

## Skipped columns

Remove a skip with `task_skip_remove`, giving the case or screen as reason,
when what you tested needs that column: `readiness` skipped while you found a
secret, a debug file or an ignored answer; `test_design` skipped while a
criterion's behavior has no test.

## Never

Fix the code or the tests, or commit. Report "not tested" as passed, or "no
accessibility issues" from a clean scan alone. Block on usability findings or
intermittent observations. Run anything with side effects against an
environment other than the task's preview.
