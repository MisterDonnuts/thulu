// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

interface Fixtures {
  list: unknown[];
  transcripts: Partial<Record<string, string[]>>;
  post: unknown;
}
const msgs = vi.hoisted((): Fixtures => ({ list: [], transcripts: {}, post: {} }));
const subs = vi.hoisted(() => new Map<string, (f: { type: string; data: unknown }) => void>());

vi.mock("../api", () => ({
  ApiError: class extends Error {},
  api: {
    get: vi.fn((path: string) => {
      if (path.endsWith("/actions")) return Promise.resolve([]);
      const turn = /\/turns\/([^/]+)\/transcript$/.exec(path);
      if (turn) {
        const lines = msgs.transcripts[decodeURIComponent(turn[1])];
        return lines ? Promise.resolve({ lines }) : Promise.reject(new Error("404"));
      }
      return Promise.resolve(msgs.list);
    }),
    post: vi.fn(() => Promise.resolve(msgs.post)),
  },
}));

vi.mock("../auth", () => ({
  apiBase: () => "",
  authDisabled: () => Promise.resolve(false),
  sessionInfo: () => Promise.resolve(null),
}));

vi.mock("../events", () => ({
  CHAT_TOPIC: "chat",
  FRAME_RESET: "reset",
  chatTurnTopic: () => "turn",
  events: {
    subscribe: (topic: string, fn: (f: { type: string; data: unknown }) => void) => {
      subs.set(topic, fn);
      return () => subs.delete(topic);
    },
    onReconnect: () => () => undefined,
  },
}));

vi.mock("./data", () => ({
  agentReady: () => true,
  loadChatAgents: () => Promise.resolve([]),
  loadTaskPicks: () => Promise.resolve(),
  onTasksLoaded: () => () => undefined,
  taskChip: () => "",
  upgradeTaskIDs: () => undefined,
}));

import { ChatConversation, type ChatInfo } from "./conversation";

const chat = {
  id: "c1",
  agent_type: "qa-recorder",
  title: "",
  status: "idle",
  updated_at: "",
} as ChatInfo;

const msg = (id: string, role: string, text: string, metadata: Record<string, string> = {}) => ({
  id,
  chat_id: "c1",
  role,
  author: role === "user" ? "ana" : "qa-recorder",
  text,
  metadata,
  created_at: "2026-12-09T23:25:00Z",
});

let conv: ChatConversation | null = null;

afterEach(() => {
  conv?.destroy();
  conv = null;
  document.body.innerHTML = "";
  msgs.transcripts = {};
  msgs.post = {};
});

const textLine = (text: string) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
const toolLine = (id: string) =>
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: "browser_navigate", input: {} }] },
  });
const turnLine = (raw: string) => subs.get("turn")?.({ type: "line", data: raw });
const chatEvent = (type: string, data: unknown) => subs.get("chat")?.({ type, data });
const flush = () => new Promise((r) => setTimeout(r, 0));

async function mount(variant?: "plain", info: ChatInfo = chat): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  conv = new ChatConversation(host, {
    chat: info,
    agent: chat.agent_type,
    commands: [],
    pickAgent: false,
    variant,
    sendMode: variant ? "steer" : undefined,
    placeholder: variant ? "Message the agent" : undefined,
  });
  await conv.load();
  return host;
}

describe("ChatConversation, plain variant", () => {
  it("leaves stopped turns out and keeps real failures", async () => {
    msgs.list = [
      msg("m1", "user", "Seguí"),
      msg("m2", "assistant", "You stopped the turn.", {
        error: "true",
        canceled: "true",
        turn_id: "m1",
      }),
      msg("m3", "assistant", "**Agent error:** boom", { error: "true", turn_id: "m1" }),
      msg("m4", "assistant", "El enlace lleva a iana.org.", { turn_id: "m1" }),
    ];
    const host = await mount("plain");
    expect(host.querySelector('[data-id="m2"]')).toBeNull();
    expect(host.querySelector('[data-id="m3"] .cx-fail')).not.toBeNull();
    expect(host.querySelector('[data-id="m4"]')?.textContent).toContain("iana.org");
  });

  it("the default variant still shows a stopped turn", async () => {
    msgs.list = [
      msg("m1", "user", "hola"),
      msg("m2", "assistant", "You stopped the turn.", {
        error: "true",
        canceled: "true",
        turn_id: "m1",
      }),
    ];
    const host = await mount();
    expect(host.querySelector('[data-id="m2"] .cx-fail')).not.toBeNull();
  });

  it("shows the agent's narration while it works and keeps it above its last message", async () => {
    msgs.list = [msg("m1", "user", "Probá la portada")];
    const host = await mount("plain", { ...chat, status: "running" });
    const line = (text: string) =>
      subs.get("turn")?.({
        type: "line",
        data: JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }),
      });
    line("Abro la portada.");
    subs.get("turn")?.({
      type: "line",
      data: JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t1", name: "browser_navigate", input: {} }] },
      }),
    });
    line("Listo: pasó sin mí.");
    await new Promise((r) => setTimeout(r, 300));
    expect(host.querySelector(".cx-note")?.textContent).toContain("Abro la portada.");
    subs.get("chat")?.({
      type: "message_added",
      data: {
        chat_id: "c1",
        message: msg("m2", "assistant", "Listo: pasó sin mí.", { turn_id: "m1" }),
      },
    });
    expect(host.querySelector("[data-live-turn]")).toBeNull();
    const turns = [...host.querySelectorAll(".cx-feed > .cx-turn")].map((e) =>
      e.textContent.trim(),
    );
    expect(turns).toEqual(["Abro la portada.", "Listo: pasó sin mí."]);
  });

  it("keeps the narration when the turn's lines and its message come back to back", async () => {
    // A machine that sends a turn's lines only when it ends sends them right before the message:
    // the notes must not leave with the live turn before they were drawn.
    msgs.list = [msg("m1", "user", "Probá la portada")];
    const host = await mount("plain", { ...chat, status: "running" });
    await new Promise((r) => setTimeout(r, 3100)); // the live turn stops waiting for a backlog
    turnLine(textLine("Hay una toma en curso. La sigo."));
    turnLine(toolLine("t1"));
    turnLine(textLine("La página no tiene ese texto. Miro la captura."));
    turnLine(toolLine("t2"));
    turnLine(textLine("Filmé la toma."));
    chatEvent("message_added", {
      chat_id: "c1",
      message: msg("m2", "assistant", "Filmé la toma.", { turn_id: "m1" }),
    });
    const notes = [...host.querySelectorAll(".cx-notes .cx-note")].map((e) => e.textContent);
    expect(notes).toEqual([
      "Hay una toma en curso. La sigo.",
      "La página no tiene ese texto. Miro la captura.",
    ]);
    expect(host.querySelector('[data-id="m2"]')?.textContent).toBe("Filmé la toma.");
  }, 10000);

  it("keeps the last line of a stopped turn as narration", async () => {
    msgs.list = [msg("m1", "user", "Probá la portada")];
    const host = await mount("plain", { ...chat, status: "running" });
    turnLine(textLine("Abro la portada."));
    turnLine(toolLine("t1"));
    turnLine(textLine("Miro la captura antes de concluir nada."));
    chatEvent("message_added", {
      chat_id: "c1",
      message: msg("m2", "assistant", "You stopped the turn.", {
        error: "true",
        canceled: "true",
        turn_id: "m1",
      }),
    });
    const notes = [...host.querySelectorAll(".cx-notes .cx-note")].map((e) => e.textContent);
    expect(notes).toEqual(["Abro la portada.", "Miro la captura antes de concluir nada."]);
    expect(host.querySelector(".cx-fail")).toBeNull();
  });

  it("reads each turn's narration back from its transcript after a reload", async () => {
    msgs.list = [
      msg("m1", "user", "Probá la portada"),
      msg("m2", "assistant", "You stopped the turn.", {
        error: "true",
        canceled: "true",
        turn_id: "m1",
      }),
      msg("m3", "user", "Seguí"),
      msg("m4", "assistant", "Pasó sin mí en 12 s.", { turn_id: "m3" }),
    ];
    msgs.transcripts = {
      m1: [textLine("Abro la portada."), toolLine("t1"), textLine("Se cortó acá.")],
      m3: [textLine("Sigo con el enlace."), toolLine("t2"), textLine("Pasó sin mí en 12 s.")],
    };
    const host = await mount("plain");
    await flush();
    const feed = [...host.querySelectorAll<HTMLElement>(".cx-feed > *:not([hidden])")];
    const notes = feed.map((e) =>
      e.classList.contains("cx-notes")
        ? [...e.querySelectorAll(".cx-note")].map((n) => n.textContent).join(" | ")
        : (e.dataset.id ?? ""),
    );
    // The stopped turn's last line is narration too; the finished turn's last line is its message.
    expect(notes).toEqual([
      "m1",
      "Abro la portada. | Se cortó acá.",
      "m3",
      "Sigo con el enlace.",
      "m4",
    ]);
  });

  it("a steer shows as the person's bubble, never as a queued chip", async () => {
    msgs.list = [msg("m1", "user", "Probá la portada")];
    const host = await mount("plain", { ...chat, status: "running" });
    msgs.post = { queued: { id: "q-1", text: "Ojo: dice Learn more.", author: "ana" } };
    chatEvent("queue_changed", {
      chat_id: "c1",
      queue: [{ id: "q-1", text: "Ojo: dice Learn more.", author: "ana" }],
    });
    expect(await conv?.sendText("Ojo: dice Learn more.")).toBe(true);
    expect(host.querySelector(".cx-chip[data-queued]")).toBeNull();
    expect(host.querySelector(".cx-user[data-pending]")?.textContent).toContain("Learn more");
    chatEvent("message_added", {
      chat_id: "c1",
      message: msg("m3", "user", "Ojo: dice Learn more."),
    });
    expect(host.querySelectorAll(".cx-user").length).toBe(2);
    expect(host.querySelector(".cx-user[data-pending]")).toBeNull();
  });

  it("a queued answer older than the queue's own events leaves no stale chip", async () => {
    msgs.list = [msg("m1", "user", "hola")];
    const host = await mount(undefined, { ...chat, status: "running" });
    msgs.post = { queued: { id: "q-1", text: "después", author: "ana" } };
    const api = (await import("../api")).api;
    vi.mocked(api.post).mockImplementationOnce(() => {
      // The turn took the message before the answer got here.
      chatEvent("queue_changed", { chat_id: "c1", queue: [] });
      return Promise.resolve(msgs.post);
    });
    expect(await conv?.sendText("después")).toBe(true);
    expect(host.querySelector(".cx-chip[data-queued]")).toBeNull();
  });

  it("uses the host's placeholder instead of naming the agent", async () => {
    msgs.list = [msg("m1", "user", "hola")];
    const host = await mount("plain");
    const input = host.querySelector("textarea") as HTMLTextAreaElement;
    expect(input.placeholder).toBe("Message the agent");
  });
});
