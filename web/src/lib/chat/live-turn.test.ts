// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveTurn, isNoiseLine } from "./live-turn";

const md = (s: string) => `<p>${s}</p>`;

const assistantText = (text: string) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
const toolUse = (id: string) =>
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] },
  });
const toolResult = (id: string) =>
  JSON.stringify({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id }] },
  });
const thinking = `{"type":"system","subtype":"thinking_tokens","estimated_tokens":50}`;

describe("isNoiseLine", () => {
  it("drops the lines the chat draws nothing from", () => {
    expect(isNoiseLine(thinking)).toBe(true);
    expect(isNoiseLine(`{"type":"system","subtype":"task_progress","x":1}`)).toBe(true);
    expect(isNoiseLine(`{"type":"system","subtype":"task_updated","x":1}`)).toBe(true);
    expect(isNoiseLine(`{"type":"tool_progress","tool_use_id":"t"}`)).toBe(true);
    expect(isNoiseLine(`{"type":"keep_alive"}`)).toBe(true);
    expect(isNoiseLine(`{"type":"rate_limit_event"}`)).toBe(true);
  });

  it("keeps init, turns and other engines' lines", () => {
    expect(isNoiseLine(`{"type":"system","subtype":"init","model":"m"}`)).toBe(false);
    for (const sub of ["task_started", "task_notification", "background_tasks_changed"])
      expect(isNoiseLine(`{"type":"system","subtype":"${sub}","x":1}`)).toBe(false);
    expect(isNoiseLine(assistantText("hola"))).toBe(false);
    expect(isNoiseLine(`{"type":"item.completed","item":{}}`)).toBe(false);
    expect(isNoiseLine(`{"type":"octopus.session","mode":"fresh"}`)).toBe(false);
  });
});

describe("LiveTurn queue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows Loading and draws nothing until the backlog stops arriving", () => {
    const onChange = vi.fn();
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md, onChange });
    expect(turn.el.querySelector(".cx-loading")).not.toBeNull();
    for (let i = 0; i < 50; i++) {
      turn.queue(toolUse(`t${i}`));
      turn.queue(thinking);
      turn.queue(toolResult(`t${i}`));
    }
    turn.queue(assistantText("listo"));
    expect(turn.stepCount()).toBe(0);
    expect(onChange).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(turn.el.querySelector(".cx-loading")).toBeNull();
    expect(turn.el.classList.contains("cx-turn-loading")).toBe(false);
    expect(turn.stepCount()).toBe(50);
    expect(turn.el.querySelector(".cx-answer")?.innerHTML).toBe("<p>listo</p>");
    // One scroll for the whole backlog, not one per line.
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("draws a run that keeps writing after the cap", () => {
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md });
    for (let i = 0; i < 30; i++) {
      turn.queue(toolUse(`t${i}`));
      vi.advanceTimersByTime(100);
    }
    expect(turn.stepCount()).toBeGreaterThan(0);
    turn.destroy();
  });

  it("stops showing Loading when the log sends nothing", () => {
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md });
    vi.advanceTimersByTime(3100);
    expect(turn.el.querySelector(".cx-loading")).toBeNull();
  });

  it("runs the end after every line queued before it", () => {
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md });
    turn.queue(toolUse("a"));
    turn.queue(toolUse("b"));
    let steps = -1;
    turn.queueEnd(() => {
      steps = turn.stepCount();
    });
    expect(steps).toBe(2);
  });

  it("draws later lines once per frame", () => {
    const onChange = vi.fn();
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md, onChange });
    turn.settle();
    onChange.mockClear();
    turn.queue(toolUse("a"));
    turn.queue(toolUse("b"));
    expect(turn.stepCount()).toBe(0);
    vi.advanceTimersByTime(300);
    expect(turn.stepCount()).toBe(2);
    expect(onChange).toHaveBeenCalledTimes(1);
    turn.destroy();
  });

  it("keeps a note on the way as a paragraph above the answer with notes on", () => {
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, notes: true, md });
    turn.queue(assistantText("Abro la portada."));
    turn.queue(toolUse("a"));
    turn.queue(toolResult("a"));
    turn.queue(assistantText("Listo."));
    vi.advanceTimersByTime(200);
    const notes = [...turn.el.querySelectorAll(":scope > .cx-note")].map((e) => e.innerHTML);
    expect(notes).toEqual(["<p>Abro la portada.</p>"]);
    expect(turn.el.querySelector(":scope > .cx-note + .cx-answer")?.innerHTML).toBe(
      "<p>Listo.</p>",
    );
    expect(turn.el.querySelector('.cx-steps-body [data-state="say"]')).toBeNull();
    expect(turn.stepCount()).toBe(1);
  });

  it("shows each line of narration of a live turn as it lands, while the turn still runs", () => {
    const turn = new LiveTurn({ agent: "dev", live: true, answer: true, notes: true, md });
    turn.queue(assistantText("Sigo grabando."));
    vi.advanceTimersByTime(200);
    // The latest line shows at once, as the answer so far.
    expect(turn.el.classList.contains("cx-turn-loading")).toBe(false);
    expect(turn.el.querySelector(":scope > .cx-answer")?.innerHTML).toBe("<p>Sigo grabando.</p>");
    turn.queue(toolUse("a"));
    vi.advanceTimersByTime(300);
    turn.queue(assistantText("Descarto esta toma."));
    vi.advanceTimersByTime(300);
    const notes = [...turn.el.querySelectorAll(":scope > .cx-note")].map((e) => e.textContent);
    expect(notes).toEqual(["Sigo grabando."]);
    expect(turn.el.querySelector(":scope > .cx-answer:not(.cx-note)")?.textContent).toBe(
      "Descarto esta toma.",
    );
    expect(turn.el.querySelector(".cx-working")).not.toBeNull();
    turn.destroy();
  });

  it("files a note on the way as a step without notes", () => {
    const turn = new LiveTurn({ agent: "dev", live: false, answer: true, md });
    turn.queue(assistantText("Abro la portada."));
    turn.queue(toolUse("a"));
    vi.advanceTimersByTime(200);
    expect(turn.el.querySelector(".cx-note")).toBeNull();
    expect(turn.el.querySelector('.cx-steps-body [data-state="say"]')?.textContent).toBe(
      "Abro la portada.",
    );
  });

  it("notesHTML reads a finished turn's narration, and a stopped turn's last line too", () => {
    const lines = [
      assistantText("Abro la portada."),
      toolUse("a"),
      toolResult("a"),
      assistantText("Miro el enlace."),
      toolUse("b"),
      assistantText("Pasó sin mí."),
    ];
    expect(LiveTurn.notesHTML(lines, md)).toEqual([
      "<p>Abro la portada.</p>",
      "<p>Miro el enlace.</p>",
    ]);
    expect(LiveTurn.notesHTML(lines, md, true)).toEqual([
      "<p>Abro la portada.</p>",
      "<p>Miro el enlace.</p>",
      "<p>Pasó sin mí.</p>",
    ]);
    expect(LiveTurn.notesHTML([], md)).toEqual([]);
  });

  it("stepsBody fills a finished turn in one pass", () => {
    const turn = LiveTurn.stepsBody([toolUse("a"), thinking, toolResult("a")], md);
    expect(turn.stepCount()).toBe(1);
    expect(turn.el.querySelector(".cx-loading")).toBeNull();
  });
});
