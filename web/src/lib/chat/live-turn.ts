// A turn drawn from the engine's own lines: live while an agent works (a chat turn or a task run),
// or replayed from a transcript to fill a finished turn's steps. Claude, Codex and OpenCode lines
// all pass through normalizeLiveEvent first.
//
// Opening a run replays its whole log, one frame per line, hundreds of them in a burst. Drawing each
// as it lands repaints the feed every time and looks like the run playing back, so lines go through
// queue(): the backlog draws in one pass once it stops arriving, later lines once per frame.
//
// One log can hold several Claude turns. An agent that launches background work (subagents, a
// background command) ends its turn while that work runs, and each completion wakes a new turn
// that ends in its own result. A result with background work still pending is a pause: the working
// line says what the run waits on and no footer is drawn. The footer is drawn once, for the whole
// log: the last result's cost (Claude's total_cost_usd is already the session's total) and the
// time from the first turn's start to the last result.

import { t } from "../../i18n";
import { liveToolPreview, normalizeLiveEvent, type LiveBlock, type LiveEvent } from "../liveview";
import {
  chatAvatarHTML,
  chatClock,
  chatCost,
  chatDuration,
  chatFootEl,
  chatLoadingHTML,
  chatSayStepEl,
  chatStepHTML,
  chatStepsHTML,
  chatStepsSummary,
  chatStoppedHTML,
  chatSubHTML,
  chatSubSumHTML,
  chatToolInfo,
  chatTokens,
  chatWorkingHTML,
  esc,
  type ChatStepState,
  type ChatToolCall,
} from "../ui";

export interface TurnResult {
  ok: boolean;
  outOfTurns: boolean;
  turns: number;
  ms: number;
  cost: number;
  outputTokens: number;
  cacheRead: number;
}

export interface LiveTurnOptions {
  agent: string;
  model?: string;
  // live draws the working line and keeps the steps open; a replay only fills the steps.
  live: boolean;
  // answer: the last text the agent wrote shows as the answer; off, it is dropped (the chat
  // message carries it).
  answer: boolean;
  // notes: a text followed by more work stays in the turn as its own paragraph above the answer,
  // instead of a step. The plain chat (Nuevo caso) drops the steps but keeps the agent's narration.
  notes?: boolean;
  open?: boolean;
  startedAt?: number;
  md: (text: string) => string;
  onStop?: () => void;
  onChange?: () => void;
}

// The backlog is in once no line came for SETTLE_MS; a run that keeps writing draws anyway after
// SETTLE_MAX_MS, and one that sent nothing yet stops showing "Loading" after FIRST_LINE_MAX_MS.
const SETTLE_MS = 150;
const SETTLE_MAX_MS = 2500;
const FIRST_LINE_MAX_MS = 3000;

// Lines the chat draws nothing from: Claude's thinking counters, task progress and updates, tool
// heartbeats. A long run is mostly these; they are dropped before parsing. Four system lines stay:
// init names the model and starts a turn; task_started, task_notification and
// background_tasks_changed say what runs in the background and when it ends.
const NOISE =
  /^\s*\{"type":"(?:tool_progress|keep_alive|rate_limit_event|system","subtype":"(?!(?:init|task_started|task_notification|background_tasks_changed)")[a-z_]+")/;

export function isNoiseLine(raw: string): boolean {
  return NOISE.test(raw);
}

// Claude names its subagent tool Agent (Task in older versions). OpenCode's task tool reports only
// once it is done, with no lines of its own, so it stays a plain step.
const SUBAGENT_TOOL = /^(Task|Agent)$/;
// A verdict is the bold lead of a subagent's answer, or the whole answer when it is this short.
const VERDICT_MAX = 90;

type Queued = string | (() => void);

interface Pending {
  el: HTMLElement;
  call: ChatToolCall;
  at: number;
}

// Where a step lands: the turn's own steps, or a subagent's.
interface Lane {
  body: HTMLElement;
  tools: ChatToolCall[];
}

interface SubAgent extends Lane {
  el: HTMLDetailsElement;
  sum: HTMLElement;
  answerEl: HTMLElement;
  desc: string;
  // The subagent's last text: its answer, or a note once more work followed it.
  text: string;
  summary: string;
  state: ChatStepState;
  // A background subagent's Agent call returns at once; only its task_notification ends it.
  async: boolean;
}

interface Background {
  agent: boolean;
  desc: string;
}

export function parseLine(raw: string): LiveEvent | null {
  const s = raw.trim();
  const i = s.indexOf("{");
  if (i < 0) return null;
  try {
    return normalizeLiveEvent(JSON.parse(s.slice(i)) as LiveEvent);
  } catch {
    return null;
  }
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function verdictOf(answer: string): string {
  const s = answer.trim();
  const bold = /^\*\*([^*\n]+)\*\*/.exec(s);
  if (bold && bold[1].length <= VERDICT_MAX) return bold[1].trim();
  return s.length <= VERDICT_MAX && !s.includes("\n") ? s : "";
}

export class LiveTurn {
  readonly el: HTMLElement;
  result: TurnResult | null = null;
  private readonly opts: LiveTurnOptions;
  private readonly details: HTMLDetailsElement;
  private readonly sum: HTMLElement;
  private readonly body: HTMLElement;
  private readonly answerEl: HTMLElement;
  private working: HTMLElement | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly tools: ChatToolCall[] = [];
  private readonly main: Lane;
  private readonly subs = new Map<string, SubAgent>();
  // Background commands by their tool call: the call returns at once, the task ends later.
  private readonly bgSteps = new Map<string, Pending>();
  private readonly asyncCalls = new Set<string>();
  private readonly background = new Map<string, Background>();
  private lastText = "";
  private timer = 0;
  private readonly started: number;
  private modelEl: HTMLElement | null = null;
  private loadingEl: HTMLElement | null = null;
  private footEl: HTMLElement | null = null;
  // A result came while background work runs: the turn waits for it.
  private paused = false;
  // A result closed the turn; more lines after it open it again.
  private ended = false;
  // The agent scheduled its own wake-up in this turn (ScheduleWakeup).
  private wakeup = false;
  private firstAt = NaN;
  private firstMs = 0;
  private turnsMs = 0;
  // Each session's last running total, and what earlier processes of a session spent.
  private readonly costs = new Map<string, number>();
  private costBase = 0;
  private readonly queued: Queued[] = [];
  private settled = false;
  private settleTimer = 0;
  private settleCap = 0;
  private cancelDraw: (() => void) | null = null;
  private batching = false;
  private dirtySummary = false;
  private dirtyAnswer = false;
  private dirtyChange = false;

  constructor(opts: LiveTurnOptions) {
    this.opts = opts;
    this.started = opts.startedAt ?? Date.now();
    const el = document.createElement("div");
    el.className = "cx-turn";
    const model = opts.model ? esc(opts.model) : "";
    el.innerHTML =
      `<div class="cx-who">${chatAvatarHTML(opts.agent)}${esc(opts.agent)}<span class="cx-who-model">${model}</span></div>` +
      chatStepsHTML({ summaryHTML: "", bodyHTML: "", open: opts.open ?? opts.live }) +
      `<div class="cx-answer"></div>`;
    this.el = el;
    this.details = el.querySelector("details") as HTMLDetailsElement;
    this.sum = el.querySelector(".cx-steps-sum") as HTMLElement;
    this.body = el.querySelector(".cx-steps-body") as HTMLElement;
    this.answerEl = el.querySelector(":scope > .cx-answer") as HTMLElement;
    this.modelEl = el.querySelector(".cx-who-model");
    this.main = { body: this.body, tools: this.tools };
    if (opts.live) this.mountWorking();
    this.renderSummary();
    this.loadingEl = document.createElement("div");
    this.loadingEl.innerHTML = chatLoadingHTML();
    this.loadingEl = this.loadingEl.firstElementChild as HTMLElement;
    el.classList.add("cx-turn-loading");
    el.querySelector(".cx-who")?.after(this.loadingEl);
    this.settleCap = window.setTimeout(() => this.settle(), FIRST_LINE_MAX_MS);
  }

  // stepsOnly hides the answer and the who line: the finished chat turn already shows both.
  static stepsBody(lines: readonly string[], md: (s: string) => string): LiveTurn {
    const turn = new LiveTurn({ agent: "", live: false, answer: false, md, open: true });
    turn.settle();
    turn.lines(lines);
    turn.finishReplay();
    return turn;
  }

  // The agent's narration in a finished turn's lines, as HTML, oldest first: each text it wrote
  // before more work. The last text is the turn's message and stays out, unless the turn was
  // stopped (last): it has no message, and its last text was narration too.
  static notesHTML(lines: readonly string[], md: (s: string) => string, last = false): string[] {
    const turn = new LiveTurn({ agent: "", live: false, answer: false, notes: true, md });
    turn.settle();
    turn.lines(lines);
    if (last) turn.keepLastAsNote();
    turn.finishReplay();
    turn.destroy();
    return [...turn.el.querySelectorAll(":scope > .cx-note")].map((n) => n.innerHTML);
  }

  stepsHTML(): string {
    return this.body.innerHTML;
  }

  // The agent's own steps; a subagent's steps count in its group.
  stepCount(): number {
    return this.tools.length;
  }

  line(raw: string): void {
    if (isNoiseLine(raw)) return;
    const ev = parseLine(raw);
    if (ev) this.event(ev);
  }

  // Draws many lines with one summary, one answer and one scroll at the end.
  lines(raws: readonly string[]): void {
    this.batching = true;
    try {
      for (const raw of raws) this.line(raw);
    } finally {
      this.batching = false;
    }
    if (this.dirtySummary) this.renderSummary();
    if (this.dirtyAnswer) this.paintAnswer();
    if (this.dirtyChange) this.changed();
    this.dirtySummary = this.dirtyAnswer = this.dirtyChange = false;
  }

  // A line from the log topic. Nothing draws until the backlog settles; after that, once per frame.
  queue(raw: string): void {
    if (!this.settled) {
      window.clearTimeout(this.settleTimer);
      this.settleTimer = window.setTimeout(() => this.settle(), SETTLE_MS);
      if (!this.queued.length) {
        window.clearTimeout(this.settleCap);
        this.settleCap = window.setTimeout(() => this.settle(), SETTLE_MAX_MS);
      }
    }
    if (isNoiseLine(raw)) return;
    this.queued.push(raw);
    if (this.settled) this.scheduleDraw();
  }

  // Runs fn after every line queued before it has drawn: the end of a log closes the turn last.
  queueEnd(fn: () => void): void {
    this.queued.push(fn);
    this.settle();
  }

  // The backlog is in (or there is none): draw what came and drop "Loading".
  settle(): void {
    window.clearTimeout(this.settleTimer);
    window.clearTimeout(this.settleCap);
    this.settleTimer = this.settleCap = 0;
    if (!this.settled) {
      this.settled = true;
      this.loadingEl?.remove();
      this.loadingEl = null;
      this.el.classList.remove("cx-turn-loading");
    }
    this.drain();
  }

  // A hidden tab gets no animation frames; a timer keeps its queue moving.
  private scheduleDraw(): void {
    if (this.cancelDraw) return;
    const run = () => {
      this.cancelDraw = null;
      this.drain();
    };
    if (document.hidden) {
      const id = window.setTimeout(run, 250);
      this.cancelDraw = () => window.clearTimeout(id);
    } else {
      const id = window.requestAnimationFrame(run);
      this.cancelDraw = () => window.cancelAnimationFrame(id);
    }
  }

  private stopDraw(): void {
    this.cancelDraw?.();
    this.cancelDraw = null;
  }

  private drain(): void {
    this.stopDraw();
    const items = this.queued.splice(0);
    let run: string[] = [];
    for (const it of items) {
      if (typeof it === "string") {
        run.push(it);
        continue;
      }
      if (run.length) this.lines(run);
      run = [];
      it();
    }
    if (run.length) this.lines(run);
  }

  event(ev: LiveEvent): void {
    switch (ev.type ?? "") {
      case "system":
        return this.system(ev);
      case "assistant":
        return this.assistant(ev);
      case "user":
        return this.user(ev);
      case "result":
        return this.turnEnded(ev);
      case "warning":
        if (ev.text) this.body.append(chatSayStepEl(String(ev.text)));
        return;
      default:
        return;
    }
  }

  private system(ev: LiveEvent): void {
    switch (ev.subtype) {
      case "init":
        if (ev.model && this.modelEl && !this.modelEl.textContent)
          this.modelEl.textContent = ev.model;
        // A later init is the next turn: a completion or a scheduled wake-up woke the agent.
        this.wakeup = false;
        this.reopen();
        return;
      case "task_started": {
        // A foreground command reports a task too; it ends with its own tool result.
        if (ev.is_backgrounded === false) return;
        const call = str(ev.tool_use_id);
        const id = str(ev.task_id);
        if (call) this.asyncCalls.add(call);
        if (id)
          this.background.set(id, {
            agent: ev.task_type === "local_agent" || !!ev.subagent_type,
            desc: str(ev.description),
          });
        const sub = this.subs.get(call);
        if (sub) {
          sub.async = true;
          if (this.opts.live) this.setSubState(sub, "run");
        }
        return this.waitChanged();
      }
      case "task_notification": {
        const call = str(ev.tool_use_id);
        this.background.delete(str(ev.task_id));
        const failed = !!ev.status && ev.status !== "completed";
        const sub = this.subs.get(call);
        if (sub) {
          if (!sub.text && !sub.summary) sub.summary = str(ev.summary);
          this.paintSub(sub);
          this.setSubState(sub, failed ? "err" : "ok");
        }
        const step = this.bgSteps.get(call);
        if (step) {
          this.bgSteps.delete(call);
          this.setStep(step, failed ? "err" : "ok", true);
        }
        return this.waitChanged();
      }
      case "background_tasks_changed": {
        if (!Array.isArray(ev.tasks)) return;
        this.background.clear();
        for (const raw of ev.tasks as unknown[]) {
          const task = (raw ?? {}) as Record<string, unknown>;
          const id = str(task.task_id);
          if (id)
            this.background.set(id, {
              agent: task.task_type === "local_agent" || !!task.subagent_type,
              desc: str(task.description),
            });
        }
        return this.waitChanged();
      }
      case undefined:
      default:
        return;
    }
  }

  private blocks(ev: LiveEvent): LiveBlock[] {
    const c = ev.message?.content;
    return Array.isArray(c) ? c : [];
  }

  // A subagent's lines carry the id of the Agent call that launched it.
  private subOf(ev: LiveEvent): SubAgent | null {
    const parent = str(ev.parent_tool_use_id);
    if (!parent) return null;
    const known = this.subs.get(parent);
    if (known) return known;
    // A log cut after the Agent call: the line still names the subagent.
    if (!ev.agent_id && !ev.task_description && !ev.subagent_type) return null;
    return this.addSub(this.main, parent, str(ev.task_description) || str(ev.subagent_type));
  }

  private assistant(ev: LiveEvent): void {
    const sub = this.subOf(ev);
    if (sub) return this.subAssistant(sub, ev);
    this.reopen();
    if (this.paused) {
      this.paused = false;
      this.setWorking(t("chat.live.thinking"), "");
    }
    for (const b of this.blocks(ev)) {
      if (b.type === "text" && b.text?.trim()) {
        this.flushText();
        this.lastText = b.text;
        this.paintAnswer();
      } else if (b.type === "thinking") {
        this.setWorking(t("chat.live.thinking"), "");
      } else if (b.type === "tool_use") {
        this.flushText();
        this.toolUse(this.main, b);
      }
    }
    this.changed();
  }

  private subAssistant(sub: SubAgent, ev: LiveEvent): void {
    for (const b of this.blocks(ev)) {
      if (b.type === "text" && b.text?.trim()) {
        this.flushSubText(sub);
        sub.text = b.text;
        this.paintSub(sub);
      } else if (b.type === "tool_use") {
        this.flushSubText(sub);
        this.toolUse(sub, b);
        this.renderSub(sub);
      }
    }
    this.changed();
  }

  // A stopped turn has no answer: its last text was a note on the way too (notes only).
  keepLastAsNote(): void {
    if (this.opts.notes) this.flushText();
  }

  // A text followed by more work was a note on the way, not the answer.
  private flushText(): void {
    if (!this.lastText) return;
    if (this.opts.notes) {
      const note = document.createElement("div");
      note.className = "cx-answer cx-note";
      note.innerHTML = this.opts.md(this.lastText);
      this.answerEl.before(note);
    } else this.body.append(chatSayStepEl(this.lastText));
    this.lastText = "";
    this.paintAnswer();
  }

  private flushSubText(sub: SubAgent): void {
    if (!sub.text) return;
    sub.body.append(chatSayStepEl(sub.text));
    sub.text = "";
    this.paintSub(sub);
  }

  private toolUse(lane: Lane, b: LiveBlock): void {
    const name = b.name ?? "";
    const call: ChatToolCall = { name, hint: liveToolPreview(name, b.input ?? {}) };
    lane.tools.push(call);
    if (lane === this.main && name === "ScheduleWakeup") this.wakeup = true;
    if (SUBAGENT_TOOL.test(name) && b.id) {
      const sub = this.addSub(lane, b.id, call.hint ?? "");
      const input = (b.input ?? {}) as Record<string, unknown>;
      if (input.run_in_background === true) sub.async = true;
    } else {
      // Codex reports a tool when it is done and gives it no id: nothing will come to close it.
      const open = !!b.id && this.opts.live;
      const el = this.stepEl(call, open ? "run" : "ok");
      lane.body.appendChild(el);
      if (b.id) this.pending.set(b.id, { el, call, at: Date.now() });
    }
    if (lane === this.main) {
      const info = chatToolInfo(call.name, call.hint);
      this.setWorking(info.label, info.text);
      this.renderSummary();
    }
  }

  private addSub(lane: Lane, id: string, desc: string): SubAgent {
    const tpl = document.createElement("template");
    tpl.innerHTML = chatSubHTML();
    const el = tpl.content.firstElementChild as HTMLDetailsElement;
    lane.body.appendChild(el);
    const sub: SubAgent = {
      el,
      sum: el.querySelector(".cx-sub-sum") as HTMLElement,
      body: el.querySelector(".cx-sub-steps") as HTMLElement,
      answerEl: el.querySelector(".cx-sub-answer") as HTMLElement,
      tools: [],
      desc,
      text: "",
      summary: "",
      state: this.opts.live ? "run" : "ok",
      async: false,
    };
    this.subs.set(id, sub);
    this.renderSub(sub);
    return sub;
  }

  private user(ev: LiveEvent): void {
    // Claude puts the tool's own result beside the content; a background Agent call says so there.
    const async = (ev.tool_use_result as { isAsync?: unknown } | undefined)?.isAsync === true;
    for (const b of this.blocks(ev)) {
      if (b.type !== "tool_result" || !b.tool_use_id) continue;
      const sub = this.subs.get(b.tool_use_id);
      if (sub) {
        if (async) sub.async = true;
        // A foreground subagent's call returns its answer: that is its end.
        if (!sub.async) this.setSubState(sub, b.is_error ? "err" : "ok");
        continue;
      }
      const p = this.pending.get(b.tool_use_id);
      if (!p) continue;
      this.pending.delete(b.tool_use_id);
      // A background command's call returns at once: its step runs until the task ends.
      if (this.asyncCalls.has(b.tool_use_id) && !b.is_error) {
        this.bgSteps.set(b.tool_use_id, p);
        continue;
      }
      this.setStep(p, b.is_error ? "err" : "ok", true);
    }
    this.changed();
  }

  private stepEl(call: ChatToolCall, state: ChatStepState, secs = 0): HTMLElement {
    const tpl = document.createElement("template");
    tpl.innerHTML = chatStepHTML(call, state, secs);
    return tpl.content.firstElementChild as HTMLElement;
  }

  private setStep(p: Pending, state: ChatStepState, timed = false): void {
    const secs = timed && this.opts.live ? Math.round((Date.now() - p.at) / 1000) : 0;
    const el = this.stepEl(p.call, state, secs);
    p.el.replaceWith(el);
    p.el = el;
  }

  private setSubState(sub: SubAgent, state: ChatStepState): void {
    if (sub.state === state) return;
    sub.state = state;
    this.renderSub(sub);
  }

  private renderSub(sub: SubAgent): void {
    sub.el.dataset.state = sub.state;
    const done = sub.state === "ok" || sub.state === "err";
    sub.sum.innerHTML = chatSubSumHTML({
      state: sub.state,
      desc: sub.desc,
      tools: sub.tools,
      verdict: done ? verdictOf(sub.text || sub.summary) : "",
    });
  }

  private paintSub(sub: SubAgent): void {
    const answer = sub.text || sub.summary;
    sub.answerEl.innerHTML = answer ? this.opts.md(answer) : "";
    if (sub.state !== "run") this.renderSub(sub);
  }

  // The end of one Claude turn. With background work still running the run is only waiting.
  private turnEnded(ev: LiveEvent): void {
    this.record(ev);
    if (typeof ev.result === "string" && ev.result.trim() && !this.lastText) {
      this.lastText = ev.result;
      this.paintAnswer();
    }
    if (this.opts.live && (this.background.size > 0 || this.wakeup)) {
      this.paused = true;
      this.paintWait();
      this.renderSummary();
      this.changed();
      return;
    }
    this.end();
  }

  // Folds a result into the run's totals. Claude's total_cost_usd is the process's running total,
  // so the last one is the cost; a total below the last is a new process resuming the session, and
  // the old total adds to it (internal/engine/claudecode costSince does the same). Tokens and turns
  // are per result and add up. The time runs from the first turn's start (its result's time minus
  // its duration) to the last result.
  private record(ev: LiveEvent): void {
    const usage = (ev.usage ?? {}) as Record<string, unknown>;
    const prev = this.result;
    const ms = num(ev.duration_ms);
    const at = Date.parse(str(ev.written_at));
    this.turnsMs += ms;
    if (!prev) {
      this.firstAt = at;
      this.firstMs = ms;
    }
    const span =
      Number.isFinite(this.firstAt) && Number.isFinite(at)
        ? this.firstMs + (at - this.firstAt)
        : this.turnsMs;
    this.result = {
      ok: !ev.is_error,
      outOfTurns: ev.subtype === "error_max_turns",
      turns: (prev?.turns ?? 0) + num(ev.num_turns),
      ms: span || Date.now() - this.started,
      cost: this.costAfter(str(ev.session_id), num(ev.total_cost_usd ?? ev.cost_usd)),
      outputTokens: (prev?.outputTokens ?? 0) + num(usage.output_tokens),
      cacheRead: (prev?.cacheRead ?? 0) + num(usage.cache_read_input_tokens),
    };
  }

  private costAfter(session: string, total: number): number {
    if (total) {
      const last = this.costs.get(session);
      if (last !== undefined && total < last) this.costBase += last;
      this.costs.set(session, total);
    }
    let sum = this.costBase;
    for (const c of this.costs.values()) sum += c;
    return sum;
  }

  // The run is over for now: one footer with the totals so far. A replay draws it at every result
  // and keeps the last; a live turn reopens if the log goes on.
  private end(): void {
    this.paused = false;
    this.ended = true;
    if (this.opts.live) {
      this.close();
      this.details.open = false;
    } else {
      this.renderSummary();
    }
    this.footEl?.remove();
    this.footEl = null;
    const r = this.result;
    if (this.opts.answer && r) {
      const status = r.outOfTurns
        ? t("chat.run.out_of_turns")
        : r.ok
          ? t("chat.run.ok")
          : t("chat.run.failed");
      this.footEl = chatFootEl([
        status,
        chatDuration(r.ms),
        chatCost(r.cost),
        r.outputTokens ? t("chat.run.output", { tokens: chatTokens(r.outputTokens) }) : "",
        r.cacheRead ? t("chat.run.cache", { tokens: chatTokens(r.cacheRead) }) : "",
      ]);
      this.el.append(this.footEl);
    }
    this.changed();
  }

  // More lines after a result: the footer goes and a live turn shows its working line again.
  private reopen(): void {
    if (!this.ended) return;
    this.ended = false;
    this.footEl?.remove();
    this.footEl = null;
    if (this.opts.live && !this.working) {
      this.mountWorking();
      this.details.open = true;
      this.renderSummary();
    }
  }

  // The end of the log (or of a replay): close what is open and draw the footer once.
  finishReplay(): void {
    this.close();
    if (this.result) this.end();
  }

  stopped(): void {
    this.close();
    this.el.insertAdjacentHTML("beforeend", chatStoppedHTML());
    this.changed();
  }

  private close(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    this.paused = false;
    this.working?.remove();
    this.working = null;
    for (const p of [...this.pending.values(), ...this.bgSteps.values()])
      if (p.el.dataset.state === "run") this.setStep(p, "ok");
    this.pending.clear();
    this.bgSteps.clear();
    for (const sub of this.subs.values()) if (sub.state === "run") this.setSubState(sub, "ok");
    if (!this.opts.answer) this.lastText = "";
    this.renderSummary();
  }

  destroy(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    window.clearTimeout(this.settleTimer);
    window.clearTimeout(this.settleCap);
    this.stopDraw();
    this.queued.length = 0;
  }

  private mountWorking(): void {
    const tpl = document.createElement("template");
    tpl.innerHTML = chatWorkingHTML({ stop: !!this.opts.onStop });
    this.working = tpl.content.firstElementChild as HTMLElement;
    this.working
      .querySelector("[data-cx-act=stop]")
      ?.addEventListener("click", () => this.opts.onStop?.());
    this.el.append(this.working);
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 1000);
    this.tick();
  }

  private waitChanged(): void {
    if (this.paused) this.paintWait();
  }

  // What a paused run waits on: its background subagents and commands, or its own wake-up.
  private paintWait(): void {
    const all = [...this.background.values()];
    const agents = all.filter((b) => b.agent).length;
    const tasks = all.length - agents;
    const a = agents ? t("chat.live.wait.agents", { count: agents }) : "";
    const b = tasks ? t("chat.live.wait.tasks", { count: tasks }) : "";
    let what: string;
    if (a && b) what = t("chat.live.wait.both", { a, b });
    else if (a || b) what = t("chat.live.wait.one", { what: a || b });
    else if (this.wakeup) what = t("chat.live.wait.wakeup");
    else what = t("chat.live.wait.resuming");
    const now = all
      .map((x) => x.desc)
      .filter(Boolean)
      .join(" · ");
    this.setWorking(what, now);
  }

  // The answer always shows the last text the agent wrote, or nothing once more work followed it.
  private paintAnswer(): void {
    if (!this.opts.answer) return;
    if (this.batching) {
      this.dirtyAnswer = true;
      return;
    }
    this.answerEl.innerHTML = this.lastText ? this.opts.md(this.lastText) : "";
  }

  private setWorking(what: string, now: string): void {
    if (!this.working) return;
    const whatEl = this.working.querySelector(".cx-working-what");
    const nowEl = this.working.querySelector(".cx-working-now");
    if (whatEl) whatEl.textContent = what;
    if (nowEl) nowEl.textContent = now;
  }

  private tick(): void {
    const el = this.working?.querySelector(".cx-working-clock");
    if (el) el.textContent = chatClock(Date.now() - this.started);
  }

  private renderSummary(): void {
    if (this.batching) {
      this.dirtySummary = true;
      return;
    }
    const live = !!this.working;
    this.sum.innerHTML = chatStepsSummary({
      live,
      ms: this.result?.ms ?? Date.now() - this.started,
      steps: this.tools.length,
      tools: live ? undefined : this.tools,
    });
    // A finished turn that did nothing has no steps to fold.
    this.details.hidden = !live && this.tools.length === 0 && !this.body.childElementCount;
  }

  private changed(): void {
    if (this.batching) {
      this.dirtyChange = true;
      return;
    }
    this.opts.onChange?.();
  }
}
