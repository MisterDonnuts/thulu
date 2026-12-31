import { describe, expect, it } from "vitest";
import {
  answersMentions,
  applyTarget,
  authorLabel,
  viewerFor,
  firstLine,
  isNoteLine,
  mentionableAgents,
  noteLink,
  prOpenedText,
  prRef,
  runsFromEvents,
  stoppedText,
  subtaskTitle,
  threadEventText,
  turnsText,
  type StreamComment,
  type StreamEvent,
  type RunInfo,
  type SystemEntry,
} from "./activity";
import {
  applyFormHTML,
  excerpt,
  runNoticesHTML,
  runPillHTML,
  resolvedLineHTML,
  systemTextHTML,
  threadActionsHTML,
  threadNoteHTML,
  type ActivityCtx,
  sourceTagHTML,
} from "./activity-html";

const at = (min: number) => new Date(Date.UTC(2026, 9, 15, 12, min)).toISOString();

const started = (inst: string, min: number, extra: Record<string, unknown> = {}): StreamEvent => ({
  id: `s-${inst}`,
  kind: "agent_run_started",
  created_at: at(min),
  payload: {
    instance_id: inst,
    agent: "coder",
    stage: "build",
    container_id: `c-${inst}`,
    ...extra,
  },
});
const finished = (inst: string, min: number, exit: number): StreamEvent => ({
  id: `f-${inst}`,
  kind: "agent_run_finished",
  created_at: at(min),
  payload: { instance_id: inst, agent: "coder", stage: "build", exit },
});
const runHTML = (run: RunInfo, ctx: ActivityCtx, errorLine = ""): string =>
  runPillHTML(run) + runNoticesHTML(run, ctx, errorLine).join("");
const comment = (id: string, min: number, extra: Partial<StreamComment> = {}): StreamComment => ({
  id,
  created_at: at(min),
  body: `comment ${id}`,
  ...extra,
});

describe("runsFromEvents", () => {
  it("numbers runs and reads their end", () => {
    const runs = runsFromEvents([
      started("a", 0),
      finished("a", 5, 0),
      started("b", 6),
      finished("b", 9, 2),
    ]);
    expect(runs.map((r) => [r.id, r.number, r.state, r.exit])).toEqual([
      ["a", 1, "done", 0],
      ["b", 2, "failed", 2],
    ]);
    expect(runs[0].containerID).toBe("c-a");
  });

  it("calls the newest run without an end running only while the task runs", () => {
    const evs = [started("a", 0), finished("a", 5, 0), started("b", 6)];
    expect(runsFromEvents(evs, { alive: true })[1].state).toBe("running");
    expect(runsFromEvents(evs, { status: "idle" })[1].state).toBe("ended");
  });

  it("adds the queued run while the task waits", () => {
    const q: StreamEvent = {
      id: "q1",
      kind: "run_queued",
      created_at: at(10),
      payload: { agent: "coder", stage: "build", reason: "workspace quota" },
    };
    const runs = runsFromEvents([started("a", 0), finished("a", 5, 0), q], { status: "queued" });
    expect(runs.at(-1)).toMatchObject({ state: "queued", number: 0, reason: "workspace quota" });
    expect(runsFromEvents([started("a", 0), q], { status: "running" })).toHaveLength(1);
  });
});

describe("words", () => {
  it("names authors without the bare user", () => {
    expect(authorLabel({ author: "user", source: "user" })).toBe("Someone");
    expect(
      authorLabel({ author: "ana@example.com", source: "user" }, { email: "ana@example.com" }),
    ).toBe("You");
    expect(authorLabel({ author: "", source: "agent" })).toBe("An agent");
    expect(authorLabel({ author: "coder", source: "agent" })).toBe("coder");
    expect(authorLabel({ author: "agent:thulu-evidence", source: "user" })).toBe("thulu-evidence");
    expect(authorLabel({ author: "agent:", source: "user" })).toBe("An agent");
    expect(authorLabel({ author: "automation", source: "automation" })).toBe("An automation");
    expect(authorLabel({ author: "", source: "automation" })).toBe("An automation");
    expect(authorLabel({ author: "octopus", source: "system" })).toBe("Thulu");
    expect(authorLabel({ author: "", source: "system" })).toBe("Thulu");
  });

  it("reads an API key by its name, never as the viewer", () => {
    expect(authorLabel({ author: "key:flow-v2 setup (claude)", source: "user" })).toBe(
      "flow-v2 setup (claude)",
    );
    expect(
      authorLabel({ author: "key:ana@example.com", source: "user" }, { email: "ana@example.com" }),
    ).toBe("ana@example.com");
    expect(authorLabel({ author: "key:", source: "user" })).toBe("Someone");
  });

  it("writes the viewer in lower case inside a sentence", () => {
    const ana = { email: "ana@example.com" };
    expect(authorLabel({ author: "ana@example.com", source: "user" }, ana)).toBe("You");
    expect(
      authorLabel({ author: "ana@example.com", source: "user" }, ana, { inSentence: true }),
    ).toBe("you");
  });

  it("reads the dev-mode operator's comments as the viewer's", () => {
    const dev = viewerFor(null, true);
    expect(authorLabel({ author: "user", source: "user" }, dev)).toBe("You");
    expect(viewerFor(null, false)).toBeNull();
    expect(viewerFor({ email: "ana@example.com" }, true)).toEqual({ email: "ana@example.com" });
  });

  it("takes the first line without its marks", () => {
    expect(firstLine("\n## Fix the *login* page\nmore")).toBe("Fix the login page");
  });

  it("titles a subtask without the label that opens a list", () => {
    expect(subtaskTitle("I traced the totals path end to end. Plan:\n1. one")).toBe(
      "I traced the totals path end to end",
    );
    expect(subtaskTitle("Steps:\n- a")).toBe("Steps");
    expect(subtaskTitle("Round the discount down.")).toBe("Round the discount down");
    expect(subtaskTitle("What about 0% VAT?")).toBe("What about 0% VAT?");
  });
});

describe("activity markup", () => {
  const ctx: ActivityCtx = {
    now: Date.parse(at(20)),
    stageLabel: (s) => s.toUpperCase(),
    eventLabel: (k) => k,
    liveAction: () => "Read main.go",
  };

  it("says a running run and its live action", () => {
    const [run] = runsFromEvents([started("a", 10)], { alive: true });
    const html = runHTML(run, ctx);
    expect(html).toContain('data-run-state="running"');
    expect(html).toContain("Read main.go");
  });

  it("says a failed run with its exit code", () => {
    const [run] = runsFromEvents([started("a", 1), finished("a", 2, 3)]);
    const html = runHTML(run, ctx, "boom");
    expect(html).toContain("Exit code 3. boom");
  });

  it("leaves Send to out when the thread needs no second step", () => {
    const html = threadActionsHTML({
      id: "t",
      replies: 2,
      resolved: false,
      agent: "coder",
      canSubtask: true,
      offerSend: false,
    });
    expect(html).not.toContain("data-thread-apply");
    expect(html).toContain("data-thread-reply");
  });

  it("leaves Reply out when the thread keeps its box open", () => {
    const html = threadActionsHTML({
      id: "t",
      replies: 1,
      resolved: false,
      agent: "coder",
      canSubtask: true,
      offerReply: false,
    });
    expect(html).not.toContain("data-thread-reply");
    expect(html).toContain("data-thread-resolve");
  });

  it("offers Send to only on an open thread with replies", () => {
    expect(
      threadActionsHTML({ id: "t", replies: 0, resolved: false, agent: "coder", canSubtask: true }),
    ).not.toContain("data-thread-apply");
    const open = threadActionsHTML({
      id: "t",
      replies: 2,
      resolved: false,
      agent: "coder",
      canSubtask: true,
    });
    expect(open).toContain("Send to coder");
    expect(open).toContain('title="Send this thread to coder to carry out"');
    const never = threadActionsHTML({
      id: "t",
      replies: 2,
      resolved: false,
      agent: "",
      canSubtask: true,
    });
    expect(never).toContain('aria-disabled="true"');
    expect(never).toContain("has not run yet");
    const assigned = threadActionsHTML({
      id: "t",
      replies: 2,
      resolved: false,
      agent: "",
      stageAgent: "desarrollador",
      canSubtask: true,
    });
    expect(assigned).toContain('aria-disabled="true"');
    expect(assigned).toContain(">Send to desarrollador<");
    expect(assigned).toContain("has not run yet");
    const gone = threadActionsHTML({
      id: "t",
      replies: 2,
      resolved: false,
      agent: "",
      goneAgent: "backend",
      canSubtask: true,
    });
    expect(gone).toContain('aria-disabled="true"');
    expect(gone).toContain("backend, the agent that worked on this task, no longer exists");
    expect(gone).not.toContain("has not run yet");
    expect(
      threadActionsHTML({ id: "t", replies: 2, resolved: true, agent: "coder", canSubtask: true }),
    ).toContain("Reopen");
  });

  it("draws the thread's actions as links in the comment footer, See in Activity last", () => {
    const html = threadActionsHTML({
      id: "t",
      replies: 0,
      resolved: false,
      agent: "coder",
      canSubtask: true,
      seeActivity: true,
    });
    expect(html).toMatch(/^<div class="act-links">/);
    expect(html).toContain("btn-link");
    expect(html).toMatch(/data-see-activity="t"[^>]*>See in Activity<\/button><\/div>$/);
    expect(
      threadActionsHTML({ id: "t", replies: 0, resolved: false, agent: "", canSubtask: false }),
    ).not.toContain("data-see-activity");
  });

  it("folds a resolved thread to one escaped line", () => {
    const html = resolvedLineHTML(
      {
        root: comment("r", 1, { body: "<b>Fix</b> it", resolved_at: at(4) }),
        replies: [comment("x", 2)],
      },
      "ana",
      ctx,
    );
    expect(html).toContain('data-thread-show="r"');
    expect(html).not.toContain("<b>");
    expect(html).toContain("by ana, 1 reply");
    expect(html).toMatch(/^<div class="row row-sm row-dim" data-thread="r" data-folded>/);
    expect(html).toContain('<span class="row-aside"><time class="comment-time"');
  });

  it("links the address preview_url handed out, and only a web one", () => {
    const line = (url: string) =>
      systemTextHTML(
        {
          id: "e",
          at: at(5),
          kind: "other",
          event: { id: "e", kind: "preview_url", created_at: at(5), payload: { port: 3000, url } },
        },
        ctx,
      );
    expect(line("http://host:41234")).toContain('href="http://host:41234"');
    expect(line("javascript:alert(1)")).not.toContain("<a ");
    expect(line("javascript:alert(1)")).not.toContain("javascript:");
  });
});

describe("runs that ended without finishing", () => {
  const ctx: ActivityCtx = {
    now: Date.parse(at(20)),
    stageLabel: (s) => s.toUpperCase(),
    eventLabel: (k) => k,
    viewer: { name: "ana" },
  };
  const notStarted: StreamEvent = {
    id: "ns1",
    kind: "run_not_started",
    created_at: at(5),
    payload: {
      stage: "build",
      agent: "coder",
      cause: "llm_credential",
      reason: "falta una credencial",
      reason_i18n: { en: "No model credential for claude-code", es: "falta una credencial" },
    },
  };

  it("draws a run that never started with its reason and where to fix it", () => {
    const runs = runsFromEvents([started("a", 1), finished("a", 2, 0), notStarted]);
    expect(runs.map((r) => [r.number, r.state])).toEqual([
      [1, "done"],
      [0, "not_started"],
    ]);
    const html = runHTML(runs[1], ctx);
    expect(html).toContain("Did not start");
    expect(html).toContain("No model credential for claude-code");
    expect(html).toMatch(/<div class="callout callout-danger">.*No model credential/s);
    expect(html).toContain('href="/settings/#llm"');
  });

  it("says a run without an agent, and opens the Agent field to fix it", () => {
    const noAgent = { ...notStarted, payload: { stage: "build", agent: "", cause: "no_agent" } };
    const run = runsFromEvents([noAgent])[0];
    const html = runHTML(run, ctx);
    expect(html).toMatch(/badge badge-danger badge-pill" data-run-state="not_started">.*No agent</);
    expect(html).toContain("data-pick-agent");
    expect(html).not.toContain('href="/agents/"');
    expect(runHTML(run, { ...ctx, fixedAbove: "no_agent" })).not.toContain("data-pick-agent");
  });

  it("calls a credential refusal what the header calls it, and leaves the link to the header", () => {
    const cred = {
      ...notStarted,
      payload: { stage: "build", agent: "coder", cause: "credential" },
    };
    const run = runsFromEvents([cred])[0];
    expect(runHTML(run, ctx)).toContain("Credential expired");
    expect(runHTML(run, ctx)).toContain('href="/credentials/"');
    expect(runHTML(run, { ...ctx, fixedAbove: "credential" })).not.toContain("/credentials/");
  });

  it("reads turns, a stop and who stopped it", () => {
    const out = runsFromEvents([
      started("a", 1, { max_turns: "30" }),
      {
        ...finished("a", 2, 1),
        payload: { instance_id: "a", stage: "build", exit: 1, outcome: "max_turns", turns: 30 },
      },
    ])[0];
    expect(out.state).toBe("out_of_turns");
    expect(turnsText(out)).toBe("30 of 30 turns");
    const card = runHTML(out, ctx);
    expect(card).toContain("Out of turns");
    expect(card).toContain("30 of 30 turns");
    expect(card).not.toContain("Exit code");

    const stopped = runsFromEvents([
      started("b", 1),
      { ...finished("b", 2, 143), payload: { instance_id: "b", exit: 143, stopped_by: "ana" } },
    ])[0];
    expect(stopped.state).toBe("stopped");
    expect(stoppedText(stopped, { name: "ana" })).toBe("Stopped by you");
    expect(stoppedText(stopped, { name: "luis" })).toBe("Stopped by ana");
    expect(runHTML(stopped, ctx)).toContain("Stopped by you");
  });

  it("gives a queued run its reason and a quota link", () => {
    const [q] = runsFromEvents(
      [
        {
          id: "q1",
          kind: "run_queued",
          created_at: at(3),
          payload: {
            stage: "build",
            agent: "coder",
            wait: "room",
            reason: "x",
            reason_i18n: { en: "The workspace has 5.5 of 6 CPU reserved" },
          },
        },
      ],
      { status: "queued" },
    );
    const html = runHTML(q, ctx);
    expect(html).toContain("The workspace has 5.5 of 6 CPU reserved");
    expect(html).toContain('href="/infra/#workspaces"');
  });
});

describe("notes in the stream", () => {
  const ctx: ActivityCtx = {
    now: Date.parse(at(20)),
    stageLabel: (s) => s,
    eventLabel: (k) => k,
  };

  it("keeps the notes a run card says and shows the rest", () => {
    expect(isNoteLine({ source: "system", key: "task.comments.run_finished" })).toBe(false);
    expect(isNoteLine({ source: "system", key: "task.comments.auditor_kick_back" })).toBe(true);
    expect(isNoteLine({ source: "system" })).toBe(false);
    expect(isNoteLine({ source: "agent", key: "x" })).toBe(false);
  });

  it("writes a note as one line without its Markdown", () => {
    const note = comment("n1", 4, {
      source: "system",
      key: "task.comments.auditor_block",
      body: "The **auditor** stopped the task.",
    });
    const entry: SystemEntry = { id: note.id, at: note.created_at, kind: "note", note };
    expect(systemTextHTML(entry, ctx)).toContain("The auditor stopped the task.");
  });

  it("draws a failed mention inside its thread with where to fix it", () => {
    const html = threadNoteHTML(
      comment("m1", 5, {
        source: "system",
        parent_id: "r",
        key: "task.comments.mention_launch_no_credential",
        body: "@reviewer could not reply: no credential",
      }),
      ctx,
    );
    expect(html).toContain("@reviewer could not reply");
    expect(html).toContain('href="/settings/#llm"');
    expect(noteLink("task.comments.run_engine_auth_failed")?.href).toBe("/settings/#llm");
    expect(noteLink("task.comments.launch_blocked")?.href).toBe("/credentials/");
    expect(noteLink("api.tasks.comments.agent_turn_limit")?.href).toBe("/agents/");
    expect(noteLink("task.comments.auditor_block")).toBeNull();
  });

  it("says who opened a pull request and names it", () => {
    expect(prOpenedText({ source: "agent" })).toBe("The agent opened a pull request");
    expect(prOpenedText({ trigger: "force_pr" })).toBe("Force PR opened a pull request");
    expect(prRef("https://github.com/acme/conduit-api/pull/42")).toBe("conduit-api#42");
    const line = systemTextHTML(
      {
        id: "e",
        at: at(3),
        kind: "other",
        event: {
          id: "e",
          kind: "pr_opened",
          created_at: at(3),
          payload: { source: "agent", url: "https://github.com/acme/api/pull/7" },
        },
      },
      ctx,
    );
    expect(line).toContain("The agent opened a pull request");
    expect(line).toContain(">api#7<");
  });
});

describe("systemTextHTML", () => {
  const ctx: ActivityCtx = { now: Date.parse(at(30)), stageLabel: (s) => s, eventLabel: (k) => k };
  const merged = (payload: Record<string, unknown>): StreamEvent => ({
    id: "m1",
    kind: "branch_merged",
    actor: "ana",
    summary: "ana merged task/x into main of api (abc1234)",
    created_at: at(10),
    payload,
  });

  it("words a merge from its payload, not the stored summary", () => {
    const html = systemTextHTML(
      {
        id: "m1",
        at: at(10),
        kind: "other",
        event: merged({ branch: "task/x", target: "main", commit: "abc1234def" }),
      },
      ctx,
    );
    expect(html).toContain("task/x");
    expect(html).toContain("abc1234");
    expect(html).not.toContain("abc1234def");
    expect(html).not.toContain("of api");
    expect(html).toContain("ana");
  });

  it("falls back to the summary when the payload says nothing", () => {
    const html = systemTextHTML({ id: "m1", at: at(10), kind: "other", event: merged({}) }, ctx);
    expect(html).toContain("of api");
  });
});

describe("mentions", () => {
  it("offers the agents the daemon lets answer a mention", () => {
    expect(answersMentions({ name: "a" })).toBe(true);
    expect(answersMentions({ name: "a", valid_stages: ["mention"] })).toBe(true);
    expect(answersMentions({ name: "a", valid_stages: ["chat"] })).toBe(true);
    expect(answersMentions({ name: "a", valid_stages: ["build"] })).toBe(false);
    const list = mentionableAgents([
      { name: "coder", valid_stages: ["build"] },
      { name: "architect", valid_stages: ["mention", "plan"] },
    ]);
    expect(list.map((a) => a.name)).toEqual(["architect"]);
  });

  it("never offers the workspace assistant, whatever its stages", () => {
    expect(answersMentions({ name: "helper", kind: "assistant", valid_stages: ["chat"] })).toBe(
      false,
    );
    expect(answersMentions({ name: "helper", kind: "assistant" })).toBe(false);
    const list = mentionableAgents([
      { name: "helper", kind: "assistant", valid_stages: ["chat"] },
      { name: "architect", valid_stages: ["chat"] },
    ]);
    expect(list.map((a) => a.name)).toEqual(["architect"]);
  });
});

describe("applyTarget", () => {
  it("names the live run's agent, else the session's, else nobody", () => {
    const base = { stage: "build", stage_assignments: { build: "coder" } };
    expect(applyTarget({ ...base, run_alive: true }).agent).toBe("coder");
    expect(applyTarget({ ...base, session_agent: "architect" }).agent).toBe("architect");
    expect(applyTarget(base)).toEqual({ agent: "", gone: "" });
  });

  it("names a deleted session agent instead of offering it", () => {
    const task = { stage: "build", session_agent: "backend" };
    const exists = (name: string) => name === "architect";
    expect(applyTarget(task, exists)).toEqual({ agent: "", gone: "backend" });
    expect(applyTarget({ ...task, session_agent: "architect" }, exists)).toEqual({
      agent: "architect",
      gone: "",
    });
    expect(applyTarget(task).agent).toBe("backend");
    expect(
      applyTarget({ ...task, run_alive: true, stage_assignments: { build: "coder" } }, exists)
        .agent,
    ).toBe("coder");
  });
});

describe("threadEventText", () => {
  const title = (id: string) => (id === "r1" ? "backoff?" : "");
  const ev = (kind: string, payload: Record<string, unknown>, actor = "ana"): StreamEvent => ({
    id: "e",
    kind,
    created_at: at(1),
    actor,
    payload,
  });

  it("says who resolved or reopened which thread", () => {
    expect(threadEventText(ev("thread_resolved", { thread_id: "r1", resolved: true }), title)).toBe(
      'ana resolved the thread "backoff?"',
    );
    expect(
      threadEventText(ev("thread_resolved", { thread_id: "gone", resolved: false }), title),
    ).toBe("ana reopened a thread");
  });

  it("says where a sent thread went", () => {
    expect(
      threadEventText(
        ev("thread_applied", { thread_id: "r1", agent: "architect", delivery: "unreachable" }),
        title,
      ),
    ).toBe('Sent the thread "backoff?" to architect: there was no session to resume');
    expect(threadEventText(ev("thread_applied", { thread_id: "r1", agent: "" }), title)).toContain(
      "there was no session",
    );
  });

  it("reads mentions and leaves other kinds alone", () => {
    expect(
      threadEventText(
        ev("mention_finished", { thread_id: "r1", posted: false }, "agent:qa"),
        title,
      ),
    ).toBe('qa finished without answering in the thread "backoff?"');
    expect(threadEventText(ev("stage_entered", {}), title)).toBe("");
  });
});

describe("excerpt", () => {
  it("drops emphasis but keeps underscores inside words", () => {
    expect(excerpt("rename _payment_events_ to **audit_log**")).toBe(
      "rename payment_events to audit_log",
    );
  });
});

describe("apply form", () => {
  it("draws the note box with Send to", () => {
    const html = applyFormHTML("r1", "coder", "<x>");
    expect(html).toContain('data-thread-apply-send="r1"');
    expect(html).toContain("&lt;x&gt;");
    expect(html).toContain("Send to coder");
  });

  it("is a thread composer that keeps the page's hooks", () => {
    const html = applyFormHTML("r1", "coder", "fix it");
    expect(html).toMatch(
      /^<div class="composer composer-thread thread-apply" data-thread-apply-form="r1">/,
    );
    expect(html).toMatch(
      /<textarea class="composer-input thread-apply-note" rows="2" placeholder="[^"]+" aria-label="[^"]+">fix it<\/textarea>/,
    );
    expect(html).toContain('data-thread-apply-cancel="r1"');
    expect(html).toMatch(/class="btn btn-primary btn-sm composer-submit"/);
    expect(html).not.toContain("composer-audience");
  });
});

describe("sourceTagHTML", () => {
  it("tints the tag by who wrote it", () => {
    expect(sourceTagHTML("agent", "Agent")).toBe(
      '<span class="tag tag-sm tag-special"><span class="tag-label">Agent</span></span>',
    );
    expect(sourceTagHTML("auditor", "Auditor")).toContain("tag-warn");
    expect(sourceTagHTML("system", "System")).toContain("tag-muted");
    expect(sourceTagHTML("user", "<you>")).toBe(
      '<span class="tag tag-sm"><span class="tag-label">&lt;you&gt;</span></span>',
    );
  });
});
