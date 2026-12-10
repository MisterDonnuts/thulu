// @vitest-environment jsdom
// A run whose agent launches background work: several Claude results in one log, subagent lines
// tagged with the Agent call that launched them. Fixtures are synthetic stream-json.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import { chatCost, chatDuration, chatTokens } from "../ui";
import { LiveTurn } from "./live-turn";

const md = (s: string) => `<p>${s}</p>`;
const j = (v: unknown) => JSON.stringify(v);

interface Sub {
  parent?: string;
}

const subFields = (o: Sub) =>
  o.parent
    ? {
        parent_tool_use_id: o.parent,
        agent_id: "agent-" + o.parent,
        subagent_type: "general-purpose",
      }
    : { parent_tool_use_id: null };

const init = () => j({ type: "system", subtype: "init", model: "claude-test" });
const text = (s: string, o: Sub = {}) =>
  j({ type: "assistant", ...subFields(o), message: { content: [{ type: "text", text: s }] } });
const tool = (id: string, name: string, input: Record<string, unknown>, o: Sub = {}) =>
  j({
    type: "assistant",
    ...subFields(o),
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
const bash = (id: string, command: string, o: Sub & { bg?: boolean } = {}) =>
  tool(id, "Bash", o.bg ? { command, run_in_background: true } : { command }, o);
const agent = (id: string, description: string) =>
  tool(id, "Agent", { description, subagent_type: "general-purpose", prompt: "check it" });
const toolResult = (id: string, o: Sub & { async?: boolean; error?: boolean } = {}) =>
  j({
    type: "user",
    ...subFields(o),
    message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !!o.error }] },
    ...(o.async ? { tool_use_result: { isAsync: true, status: "async_launched" } } : {}),
  });
const started = (task: string, call: string, type: string, description: string) =>
  j({
    type: "system",
    subtype: "task_started",
    task_id: task,
    tool_use_id: call,
    task_type: type,
    description,
    is_backgrounded: true,
  });
const notified = (task: string, call: string, summary: string, status = "completed") =>
  j({
    type: "system",
    subtype: "task_notification",
    task_id: task,
    tool_use_id: call,
    status,
    summary,
  });
const tasks = (...list: Array<[string, string, string]>) =>
  j({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: list.map(([task_id, task_type, description]) => ({ task_id, task_type, description })),
  });
const result = (o: {
  cost: number;
  ms: number;
  at?: string;
  out?: number;
  text?: string;
  session?: string;
}) =>
  j({
    type: "result",
    session_id: o.session ?? "sess-1",
    subtype: "success",
    is_error: false,
    num_turns: 1,
    duration_ms: o.ms,
    total_cost_usd: o.cost,
    usage: { output_tokens: o.out ?? 0 },
    result: o.text ?? "",
    ...(o.at ? { written_at: o.at } : {}),
  });

const T1 = "2026-12-02T13:15:33.000Z";
const T2 = "2026-12-02T13:16:00.000Z";
const T3 = "2026-12-02T13:17:30.000Z";
const T4 = "2026-12-02T13:20:00.000Z";
const FIRST_MS = 349_000;
const WHOLE_MS = FIRST_MS + (Date.parse(T4) - Date.parse(T1));

const AGENT_A = "Verify finding A";
const AGENT_B = "Verify finding B";
const BUILD = "Build and lint a copy";

// First turn: one command, two background subagents and a background build, then a result.
const turn1 = [
  init(),
  bash("b1", "git diff"),
  toolResult("b1"),
  text("Launching the verifiers."),
  agent("ag1", AGENT_A),
  tasks(["a1", "local_agent", AGENT_A]),
  started("a1", "ag1", "local_agent", AGENT_A),
  toolResult("ag1", { async: true }),
  agent("ag2", AGENT_B),
  tasks(["a1", "local_agent", AGENT_A], ["a2", "local_agent", AGENT_B]),
  started("a2", "ag2", "local_agent", AGENT_B),
  toolResult("ag2", { async: true }),
  bash("bb", "npm run build && npm run lint", { bg: true }),
  tasks(
    ["a1", "local_agent", AGENT_A],
    ["a2", "local_agent", AGENT_B],
    ["bk", "local_bash", BUILD],
  ),
  started("bk", "bb", "local_bash", BUILD),
  toolResult("bb"),
  bash("s1", "grep -rn callback src", { parent: "ag1" }),
  toolResult("s1", { parent: "ag1" }),
  bash("s2", "sed -n 1,40p src/app.ts", { parent: "ag2" }),
  toolResult("s2", { parent: "ag2" }),
  text("**CONFIRMED.** The callback never reads the store.", { parent: "ag1" }),
  text("The verifiers and the build are still going."),
  result({ cost: 3.39, ms: FIRST_MS, at: T1, out: 27_000, text: "still going" }),
];

// The first subagent ends and wakes a turn; it ends while the rest still runs.
const turn2 = [
  notified("a1", "ag1", "**CONFIRMED.** The callback never reads the store."),
  tasks(["a2", "local_agent", AGENT_B], ["bk", "local_bash", BUILD]),
  init(),
  text("Finding A is confirmed."),
  result({ cost: 4.35, ms: 3000, at: T2, out: 100 }),
];

const turn3 = [
  bash("s3", "rg bootstrap src", { parent: "ag2" }),
  toolResult("s3", { parent: "ag2" }),
  text("**Verdict: PLAUSIBLE.** The race is real but rare.", { parent: "ag2" }),
  notified("a2", "ag2", "**Verdict: PLAUSIBLE.** The race is real but rare."),
  tasks(["bk", "local_bash", BUILD]),
  init(),
  text("Finding B is plausible. Waiting on the build."),
  result({ cost: 4.35, ms: 5000, at: T3, out: 150 }),
];

// The build ends and the last turn writes the verdict.
const turn4 = [
  notified("bk", "bb", "build ok"),
  tasks(),
  init(),
  bash("b2", "tail -5 build.log"),
  toolResult("b2"),
  text("Verdict: two findings, build green."),
  result({ cost: 4.5, ms: 6000, at: T4, out: 900 }),
];

const allLines = [...turn1, ...turn2, ...turn3, ...turn4];

const foots = (turn: LiveTurn) => turn.el.querySelectorAll(".cx-foot");
const working = (turn: LiveTurn) => turn.el.querySelector(".cx-working-what")?.textContent ?? null;
const workingNow = (turn: LiveTurn) =>
  turn.el.querySelector(".cx-working-now")?.textContent ?? null;
const mainNotes = (turn: LiveTurn) =>
  [...turn.el.querySelectorAll('.cx-steps-body > .cx-step[data-state="say"]')].map(
    (e) => e.textContent,
  );
const sub = (turn: LiveTurn, desc: string) =>
  [...turn.el.querySelectorAll<HTMLDetailsElement>(".cx-sub")].find((d) =>
    d.querySelector(".cx-sub-sum")?.textContent.includes(desc),
  );
const answer = (turn: LiveTurn) => turn.el.querySelector(":scope > .cx-answer")?.innerHTML;
const agents = (n: number) => t("chat.live.wait.agents", { count: n });
const bgTasks = (n: number) => t("chat.live.wait.tasks", { count: n });

describe("LiveTurn with background work", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function liveRun(): LiveTurn {
    const turn = new LiveTurn({ agent: "reviewer", live: true, answer: true, md });
    turn.settle();
    return turn;
  }

  it("waits instead of finishing while subagents and a build run", () => {
    const turn = liveRun();
    turn.lines(turn1);

    expect(foots(turn)).toHaveLength(0);
    expect(working(turn)).toBe(t("chat.live.wait.both", { a: agents(2), b: bgTasks(1) }));
    expect(workingNow(turn)).toBe([AGENT_A, AGENT_B, BUILD].join(" · "));
    expect(answer(turn)).toBe("<p>The verifiers and the build are still going.</p>");
    // The background build's step keeps running until its task ends.
    const steps = [...turn.el.querySelectorAll(".cx-steps-body > .cx-step")];
    const build = steps.find((s) => s.textContent.includes("npm run build"));
    expect(build?.getAttribute("data-state")).toBe("run");

    turn.lines(turn2);
    expect(foots(turn)).toHaveLength(0);
    expect(working(turn)).toBe(t("chat.live.wait.both", { a: agents(1), b: bgTasks(1) }));

    turn.lines(turn3);
    expect(foots(turn)).toHaveLength(0);
    expect(working(turn)).toBe(t("chat.live.wait.one", { what: bgTasks(1) }));
    expect(workingNow(turn)).toBe(BUILD);
    turn.destroy();
  });

  it("nests subagent steps under their Agent call and keeps them out of the agent's count", () => {
    const turn = liveRun();
    turn.lines(turn1);

    // b1, ag1, ag2, bb: the agent's own four calls.
    expect(turn.stepCount()).toBe(4);
    const a = sub(turn, AGENT_A);
    const b = sub(turn, AGENT_B);
    expect(a?.dataset.state).toBe("run");
    expect(a?.querySelectorAll(".cx-sub-steps > .cx-step")).toHaveLength(1);
    expect(b?.querySelectorAll(".cx-sub-steps > .cx-step")).toHaveLength(1);
    expect(a?.querySelector(".cx-sub-sum")?.textContent).toContain(
      t("chat.steps.kinds.cmd", { count: 1 }),
    );
    // The subagent's answer is its own, not a note of the agent.
    expect(a?.querySelector(".cx-sub-answer")?.innerHTML).toContain("CONFIRMED");
    expect(mainNotes(turn).some((n) => n.includes("CONFIRMED"))).toBe(false);
    expect(answer(turn)).not.toContain("CONFIRMED");

    turn.lines(turn2);
    expect(a?.dataset.state).toBe("ok");
    expect(a?.querySelector(".cx-sub-verdict")?.textContent).toBe("CONFIRMED.");
    expect(b?.dataset.state).toBe("run");
    turn.destroy();
  });

  it("draws one footer when the run ends: last cost, whole duration", () => {
    const turn = liveRun();
    turn.lines(allLines);

    expect(foots(turn)).toHaveLength(1);
    const foot = foots(turn)[0].textContent;
    expect(foot).toContain(t("chat.run.ok"));
    expect(foot).toContain(chatCost(4.5));
    expect(foot).not.toContain(chatCost(3.39));
    expect(foot).toContain(chatDuration(WHOLE_MS));
    expect(foot).toContain(t("chat.run.output", { tokens: chatTokens(27_000 + 100 + 150 + 900) }));
    expect(turn.el.querySelector(".cx-working")).toBeNull();
    expect(turn.el.querySelector(".cx-steps-sum")?.textContent).toContain(chatDuration(WHOLE_MS));
    expect(turn.result?.ms).toBe(WHOLE_MS);
    expect(answer(turn)).toBe("<p>Verdict: two findings, build green.</p>");
    // Each turn's closing text stays inside the box as a note.
    expect(mainNotes(turn)).toEqual([
      "Launching the verifiers.",
      "The verifiers and the build are still going.",
      "Finding A is confirmed.",
      "Finding B is plausible. Waiting on the build.",
    ]);
    expect(sub(turn, AGENT_B)?.querySelector(".cx-sub-verdict")?.textContent).toBe(
      "Verdict: PLAUSIBLE.",
    );
    expect(turn.el.querySelector('.cx-step[data-state="run"]')).toBeNull();
    // The end of the log draws it again, still once.
    turn.finishReplay();
    expect(foots(turn)).toHaveLength(1);
  });

  it("replays a finished run with one footer", () => {
    const turn = new LiveTurn({ agent: "reviewer", live: false, answer: true, md });
    for (const l of allLines) turn.queue(l);
    turn.queueEnd(() => turn.finishReplay());

    expect(foots(turn)).toHaveLength(1);
    expect(foots(turn)[0].textContent).toContain(chatCost(4.5));
    expect(foots(turn)[0].textContent).toContain(chatDuration(WHOLE_MS));
    expect(turn.el.querySelector(".cx-working")).toBeNull();
    expect(turn.stepCount()).toBe(5);
    expect(sub(turn, AGENT_A)?.dataset.state).toBe("ok");
  });

  it("marks a failed background task", () => {
    const turn = liveRun();
    turn.lines([
      ...turn1.slice(0, -1),
      notified("a1", "ag1", "it crashed", "failed"),
      notified("bk", "bb", "exit 2", "failed"),
    ]);
    expect(sub(turn, AGENT_A)?.dataset.state).toBe("err");
    const build = [...turn.el.querySelectorAll(".cx-steps-body > .cx-step")].find((s) =>
      s.textContent.includes("npm run build"),
    );
    expect(build?.getAttribute("data-state")).toBe("err");
    turn.destroy();
  });

  it("ends a foreground subagent with its tool result", () => {
    const turn = liveRun();
    turn.lines([
      init(),
      agent("ag", "Look around"),
      bash("s", "ls", { parent: "ag" }),
      toolResult("s", { parent: "ag" }),
      text("Nothing odd.", { parent: "ag" }),
      toolResult("ag"),
      text("All good."),
      result({ cost: 0.2, ms: 9000 }),
    ]);
    expect(sub(turn, "Look around")?.dataset.state).toBe("ok");
    expect(sub(turn, "Look around")?.querySelector(".cx-sub-verdict")?.textContent).toBe(
      "Nothing odd.",
    );
    expect(turn.stepCount()).toBe(1);
    expect(foots(turn)).toHaveLength(1);
  });

  it("waits on a wake-up the agent scheduled", () => {
    const turn = liveRun();
    turn.lines([
      init(),
      tool("w", "ScheduleWakeup", { delaySeconds: 900, reason: "later" }),
      toolResult("w"),
      result({ cost: 1, ms: 1000 }),
    ]);
    expect(foots(turn)).toHaveLength(0);
    expect(working(turn)).toBe(t("chat.live.wait.wakeup"));
    turn.destroy();
  });
});

describe("LiveTurn with one result", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("finishes a chat turn at its result, as before", () => {
    const turn = new LiveTurn({ agent: "dev", live: true, answer: true, md });
    turn.settle();
    turn.lines([
      init(),
      bash("a", "ls"),
      toolResult("a"),
      text("Done."),
      result({ cost: 0.12, ms: 4200, out: 300 }),
    ]);
    expect(foots(turn)).toHaveLength(1);
    expect([...foots(turn)[0].children].map((s) => s.textContent)).toEqual([
      t("chat.run.ok"),
      chatDuration(4200),
      chatCost(0.12),
      t("chat.run.output", { tokens: chatTokens(300) }),
    ]);
    expect(turn.el.querySelector(".cx-working")).toBeNull();
    expect(turn.el.querySelector("details")?.open).toBe(false);
    expect(answer(turn)).toBe("<p>Done.</p>");
    expect(turn.result?.ms).toBe(4200);
  });

  it("reopens when the log goes on after a result", () => {
    const turn = new LiveTurn({ agent: "dev", live: true, answer: true, md });
    turn.settle();
    turn.lines([init(), text("First."), result({ cost: 0.1, ms: 1000 })]);
    expect(foots(turn)).toHaveLength(1);
    turn.lines([init(), bash("a", "ls")]);
    expect(foots(turn)).toHaveLength(0);
    expect(turn.el.querySelector(".cx-working")).not.toBeNull();
    turn.lines([toolResult("a"), text("Second."), result({ cost: 0.3, ms: 2000 })]);
    expect(foots(turn)).toHaveLength(1);
    expect(foots(turn)[0].textContent).toContain(chatCost(0.3));
  });

  it("adds a resumed process's cost to the one before it", () => {
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md });
    turn.settle();
    turn.lines([
      text("One."),
      result({ cost: 1, ms: 1000 }),
      result({ cost: 1.25, ms: 1000 }),
      // A new process resumes the session: its running total starts over.
      result({ cost: 0.5, ms: 1000 }),
    ]);
    expect(turn.result?.cost).toBe(1.75);
    expect(foots(turn)).toHaveLength(1);
  });

  it("draws Codex lines through the normalizer", () => {
    const turn = new LiveTurn({ agent: "codex", live: true, answer: true, md });
    turn.settle();
    turn.lines([
      j({ type: "thread.started", thread_id: "th" }),
      j({ type: "item.completed", item: { type: "command_execution", command: "ls" } }),
      j({ type: "item.completed", item: { type: "agent_message", text: "Listed." } }),
      j({ type: "turn.completed", usage: { output_tokens: 40 } }),
    ]);
    expect(turn.stepCount()).toBe(1);
    expect(foots(turn)).toHaveLength(1);
    expect(turn.el.querySelector(".cx-working")).toBeNull();
    expect(answer(turn)).toBe("<p>Listed.</p>");
  });

  it("keeps OpenCode's task tool a plain step", () => {
    const turn = new LiveTurn({ agent: "opencode", live: true, answer: true, md });
    turn.settle();
    turn.lines([
      j({
        type: "tool_use",
        sessionID: "s",
        part: { tool: "task", callID: "c1", state: { input: { description: "look" } } },
      }),
      j({ type: "text", sessionID: "s", part: { text: "Looked." } }),
      j({ type: "step_finish", sessionID: "s", part: { reason: "stop" } }),
    ]);
    expect(turn.el.querySelector(".cx-sub")).toBeNull();
    expect(turn.stepCount()).toBe(1);
    expect(foots(turn)).toHaveLength(1);
  });

  it("fills a chat transcript's steps with subagents folded", () => {
    const turn = LiveTurn.stepsBody(allLines, md);
    expect(turn.stepCount()).toBe(5);
    expect(turn.stepsHTML()).toContain("cx-sub");
    expect(foots(turn)).toHaveLength(0);
  });
});
