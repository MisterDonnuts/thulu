# Recording a case from the Evidence library

A library case says in words what has to work ("Login takes you to the
dashboard"). You record it once, in the chat Thulu opens for that. From then
on Thulu replays your take with no model against any environment (by hand,
on a schedule or after a deploy), and each run leaves a video, screenshots and
a pass/fail per verification. The people who look at those runs are QA or
product people: they read your labels and your verifications, never the take.

This skill applies only in a recording chat. In a task, evidence is delivered
with `evidence_publish` (skill `octopus-browser-evidence`).

## Walkthrough

```
evidence_recording                                   # case, environment, login names
browser_new_session(viewport_width=1440, viewport_height=900)
browser_navigate(url="https://staging.example.com/login")   # the environment's base URL
evidence_start(title="EV-3 · Login takes you to the dashboard")
browser_get_state
browser_type(index=2, secret="QA_EMAIL", label="I type the test account's email")
browser_type(index=3, secret="QA_PASSWORD", label="And its password")
browser_click(index=4, label="I sign in")
evidence_verify(case="EV-3", expected="/dashboard", check="url", label="I reach the dashboard")
evidence_verify(case="EV-3", expected="Hi, QA", check="text",
                target="[data-testid=greeting]", label="It greets me by name")
evidence_finish                                      # look at the contact sheet
evidence_save_case(take_id=...)
```

## Before filming

- Call `evidence_recording` first. It returns the case's title, steps and
  expected result, the environment (its visible name `display_name` or, if
  that is empty, `name`, the project, whether it is production and the base
  URL) and the names of its test logins. If it answers that there is no open
  recording, do not go on with this skill.
- If you do not know the app, walk through the flow once without recording
  (`browser_navigate`, `browser_get_state`). What you explore before
  `evidence_start` does not go into the take.
- Start the take at the environment's base URL or at the page where the case
  starts. Navigations to the same origin are stored as paths (`/login`), and
  that lets the take replay in another environment.

## Shared flows

Steps several cases repeat (log in, add to cart) are stored once per project
as a flow. Inside the take, `evidence_flows(session_id)` lists the flows that
apply on the current page with their parameters, and
`evidence_use_flow(session_id, flow, params)` plays one and keeps it as a
single step that calls it by name. Use one instead of filming those steps
again: when the flow is fixed, every case that calls it replays the fix. A flow
that starts on another page answers that it does not apply here; open its page
first.

A case that starts where another library case already gets (a product page,
the admin's inventory) does not film the way there again:
`evidence_replay(session_id, case: "EV-n", until: "/products/:id")` plays that
case into the take and stops once the page is that one.

## One case, one flow

- Record what the case's steps and expected result say. If the case mixes two
  flows, record the main one and tell the person that the other deserves its
  own case.
- Between 3 and 8 verifications, each one on something from the expected
  result.
- Write the labels with the case's words, telling what happens: "I sign in
  with the test account", not "Click on #submit". The label is the video's
  subtitle and the name of each verification in the results table, so it has
  to read the same in every run: no times, ids or data of the day.

## Verifying so the replay measures

- Every verification carries `check` + `target` (or `check="url"` /
  `"title"`, which need no target). With `observed` alone, each replay copies
  what you saw today and never fails. `evidence_save_case` warns if any was
  left that way. If one really has only `observed`, keep it to one sentence:
  it is a row of the results table.
- Pick targets that survive a redesign: test id, role and accessible name.
  Avoid ones that depend on data that changes (a total, a date, a customer),
  unless that data is what the case tests.
- For values that change from one environment to another, `match="contains"`
  or `match="regex"`.
- `evidence_verify` waits up to `timeout_ms` (5 s by default) for the value to
  match, so data that arrives late does not show red.
- `case` carries the case key (`EV-3`), in all of them. Each run judges all
  the verifications together: `pass` if they all pass, `fail` if one fails,
  `blocked` if a step failed before reaching a verification.

## Test logins

- `evidence_recording` lists the names (`QA_EMAIL`, `QA_PASSWORD`). Type them
  with `browser_type(secret="QA_PASSWORD")`, without `text`: thulu-browser asks
  Thulu for the value, types it as dots and the take stores only the name.
  You never see it, and on each replay the runner fills in the value of the
  environment it runs in.
- Never ask the person for a password or write it in `text`. If a login the
  case needs is missing, tell them which one: anyone on the team adds it in
  Evidence → Environments, and an admin does if the environment is production.
- If the login fails with the stored values, do not try others. Report that
  the test account for that environment does not get in.

## Steps that change data

- Avoid creating, deleting, paying for or sending anything, unless the case is
  about that.
- If the case is about that, start with `evidence_start(changes_data=true)` and
  tell the person: a take that changes data does not replay on its own, so
  every automatic run will end in `error`. It stays as a reference recording.

## Reviewing and saving

- Look at the contact sheet `evidence_finish` returns. Each frame makes sense
  with its label, no verification turned red without you expecting it and no
  step says STEP FAILED.
- If something went wrong, fix the take before filming again: before
  `evidence_finish`, `evidence_drop_step` takes out a detour or a wrong
  verification; after it, `evidence_get_take` gives you the take as JSON and
  `evidence_save_case(take=...)` saves the fixed version.
- Do not run a fixed take with `evidence_render` before saving it. Thulu runs
  every take you save in a clean browser, so that would be the same run twice.
- Leave what a click already carries: `shows` makes the replay wait for the
  button to show that icon (a player that is still loading) and `alt` holds
  other ways to reach the same button.
- Save with `evidence_save_case(take_id=...)`. There is no task here, so do not
  use `evidence_publish`.
- The take has to replay without a repo's library: no `use` steps and no
  `@name` targets. A take recorded live already meets this.
- Re-recording an EV-n case: you save only once. Saving closes the recording
  and Thulu queues a first run of the case in the same environment. Do not
  wait for it. A new case works differently: see "New case" below.

## New case (the person watches)

When `evidence_recording` says `mode: new`, the chat was opened from Tests →
New case. There is no EV-n case yet: the person wrote what they want to
check, watches your browser live next to the chat and saves the case
themselves once your take has passed on its own.

1. `evidence_recording` first. Then `browser_new_session`, `browser_navigate`
   to the base URL and `evidence_start` right away: everything the person sees
   should be in the take. Title it in the person's words, without a key.
2. Every word you write in this chat is in the person's language (the
   language of the brief): labels, narration, asides between two tool calls
   and the report. This skill and its examples are in English; translate
   them. A Spanish brief gets Spanish lines only, never an English aside
   such as "Saving the case." or "Contact sheet reads well."
3. Narrate as you go: before each part of the flow, write one short line
   ("Opening Staging with the test account.", "Now the Profile page."), and
   say why when you drop a step or film again. The chat shows these lines
   while you work; without them the person watches a silent browser.
   Write as you would to someone who does not test software, in plain words
   and plain text:
   - no tool names, selectors, step numbers or code formatting (no
     backticks);
   - no recording jargon: say "the recording" or "filming", not take, replay
     or contact sheet; "the tab's title", not `title`;
   - no PASS/FAIL in capitals: "it failed when it should not have", "it
     passed";
   - no ids (recording, take or render), no HTML (h1, href), no window
     sizes, and the environment by the name the brief gives it, not its
     slug;
   - the person sees your text only, never your screenshots: do not point
     at an image "above in this chat".

   > I throw away what I filmed: it looked for a heading the page no longer
   > has. Filming again, checking the tab's title instead.
4. A detour that did not lead anywhere (you opened the wrong page) or a
   verification you wrote wrong: `evidence_drop_step(index)`, before
   `evidence_finish`. The case panel strikes it out and the replay skips it.
5. The person can stop you at any moment and write. Their message changes the
   plan from here on, and the page is as they left it. Call
   `evidence_recording`, which lists the steps already in the take, and look at
   the page before acting: do not repeat steps and do not start over.
   - "About «X», in «Y»: …", in the person's language, means they pointed at that
     control on the page you have open. Y is the card or row it is in, given
     when several controls share the name.
   - Something that has to be true ("it has to say 1.5x") is a check:
     `evidence_verify` it at that point of the flow.
   - Something to do is a new step, done now unless they say when.
   - A change of direction replaces what was still missing. Steps that no
     longer belong come out with `evidence_drop_step`, last one first.
   - With an executor, it never sees the message: what you pass in `goals` is
     all it knows. Call `browser_drive` with the whole updated list: the
     sub-goals already done with the same words, so they stay done, then the
     new ones in their place, without the ones the person dropped. Name the
     control and where it is in `steps`. A `hint` is only for how to do
     something already in the list.
   - Say in one line what you changed, then go on until the case is saved.
6. `evidence_finish`, then `evidence_save_case(take_id, feature="<existing or
   new feature name>")`. It waits for the replay without you, which the person
   watches live. If that replay fails because of the take, fix it as JSON and
   save it with `evidence_save_case(take=..., feature=...)`, which runs it
   again: no `evidence_render` in between. The case is
   still a draft: it reaches the library only when the person presses
   "Guardar en la biblioteca", so never write that you saved it. Report in
   two lines, in the person's language: the result ("Passed on its own in
   38 s" or what failed), and where it should live: the feature and whether
   it can also run in production, citing the writes the tool returned
   ("PATCH /preferences changes account data"). Nothing else: no step list,
   no TC ids or PASS/FAIL, no selectors, no "what I did not test", no third
   paragraph about a first attempt you threw away (you already said it while
   narrating). If the person asks for a change, film again and save again.

   > Passed on its own in 12 s, and the link leads to iana.org.
   > I propose the feature Portada, also in production: the page only reads,
   > no HTTP writes. Save it with "Guardar en la biblioteca".

Type only the secrets of the account the brief names. The person decides the
feature, production and collections with "Guardar en la biblioteca"; you only
propose them, so never ask which feature the case goes in.

## Closing

Tell the person in two short lines what you recorded and that the first run
is already queued:

> I recorded EV-3: signing in with the test account and reaching the dashboard, with 3 verifications.
> A first run is queued on Staging; the result will show up in the case.

If the take changes data or is missing something (a login, a verification you
could not measure), add a line saying so.

## Common errors

- "there is no open recording in this chat": `evidence_recording` and
  `evidence_save_case` only work in the chat opened from Evidence → a case →
  Record with agent, and only until the take is saved.
- "no test login named X": the name is misspelled or the environment does not
  have it. Use exactly the ones `evidence_recording` lists.
- The take does not compile on save: it has `use` steps or `@name` targets.
  Record it live or replace them with selectors.
- A verification passes live and fails on the first run: almost always the
  target depended on data from that session. Change it to a test id or a role
  and record again.
