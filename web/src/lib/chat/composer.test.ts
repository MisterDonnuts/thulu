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
