// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatComposer, type ChatComposerOptions } from "./composer";

const mounted: ChatComposer[] = [];

function make(extra: Partial<ChatComposerOptions> = {}) {
  const onSubmit = vi.fn<ChatComposerOptions["onSubmit"]>(() => true);
  const c = new ChatComposer({
    agent: "tester",
    pickAgent: false,
    started: true,
    commands: [],
    placeholder: "",
    onSubmit,
    ...extra,
  });
  c.mount(document.body);
  mounted.push(c);
  return { c, onSubmit };
}

async function enter(c: ChatComposer, text: string): Promise<void> {
  const input = c.form.querySelector("textarea") as HTMLTextAreaElement;
  input.value = text;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await Promise.resolve();
}

afterEach(() => {
  for (const c of mounted.splice(0)) c.destroy();
  document.body.innerHTML = "";
});

describe("ChatComposer sendMode steer", () => {
  it("sends steer while a turn runs and plainly when idle", async () => {
    const { c, onSubmit } = make({ sendMode: "steer", plain: true });
    c.setLive(true);
    await enter(c, "Está en Ajustes");
    expect(onSubmit).toHaveBeenLastCalledWith("Está en Ajustes", [], "steer");
    c.setLive(false);
    await enter(c, "Seguí");
    expect(onSubmit).toHaveBeenLastCalledWith("Seguí", [], "");
  });

  it("shows no queue menu, no # button and no hint", () => {
    const { c } = make({ sendMode: "steer", plain: true });
    c.setLive(true);
    expect(c.form.querySelector('[data-cx="send-menu"]')).toBeNull();
    expect(c.form.querySelector('[data-cx="hash"]')).toBeNull();
    expect(c.hint.hidden).toBe(true);
  });

  it("keeps its placeholder while live: nothing waits for the turn to end", () => {
    const { c } = make({
      sendMode: "steer",
      plain: true,
      placeholder: "Message the agent",
      livePlaceholder: "Sends when the turn ends",
    });
    c.setLive(true);
    const input = c.form.querySelector("textarea") as HTMLTextAreaElement;
    expect(input.placeholder).toBe("Message the agent");
  });

  it("keeps queueing while live without it", async () => {
    const { c, onSubmit } = make();
    c.setLive(true);
    await enter(c, "después");
    expect(onSubmit).toHaveBeenLastCalledWith("después", [], "queue");
    expect(c.form.querySelector('[data-cx="send-menu"]')).not.toBeNull();
  });
});

describe("ChatComposer text", () => {
  it("keeps what was typed while the message was on its way", async () => {
    let done = (_ok: boolean): void => undefined;
    const onInput = vi.fn();
    const { c } = make({ onInput, onSubmit: () => new Promise((r) => (done = r)) });
    await enter(c, "first");
    const input = c.form.querySelector("textarea") as HTMLTextAreaElement;
    input.value = "first and second";
    done(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(c.value).toBe("and second");
    expect(onInput).toHaveBeenLastCalledWith("and second");
  });

  it("leaves only what was added in the draft when it goes with a message on its way", async () => {
    const onInput = vi.fn();
    const { c } = make({ onInput, onSubmit: () => new Promise(() => undefined) });
    await enter(c, "first");
    expect(onInput).not.toHaveBeenCalledWith("");
    c.value = "first and second";
    c.destroy();
    expect(onInput).toHaveBeenLastCalledWith("and second");
  });

  it("says nothing of the draft once gone", async () => {
    for (const ok of [true, false]) {
      let done = (_ok: boolean): void => undefined;
      const onInput = vi.fn();
      const { c } = make({ onInput, onSubmit: () => new Promise((r) => (done = r)) });
      await enter(c, "first");
      c.destroy();
      onInput.mockClear();
      done(ok);
      await new Promise((r) => setTimeout(r, 0));
      expect(onInput).not.toHaveBeenCalled();
    }
  });

  it("tells about a text put in by a suggestion as if it was typed", () => {
    const onInput = vi.fn();
    const { c } = make({ onInput });
    c.value = "What needs me?";
    expect(onInput).toHaveBeenCalledWith("What needs me?");
  });
});
