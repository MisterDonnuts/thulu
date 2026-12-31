// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Msg {
  id: string;
  role: string;
  text: string;
  created_at: string;
}
const db = vi.hoisted(() => ({
  topics: [] as string[],
  messages: (): Promise<Msg[]> => Promise.resolve([]),
  post: (): Promise<unknown> => Promise.resolve({}),
  suggest: (): Promise<string[]> => Promise.resolve([]),
}));

vi.mock("../api", () => ({
  ApiError: class extends Error {},
  api: {
    get: (path: string) => (path.endsWith("/actions") ? Promise.resolve([]) : db.messages()),
    post: () => db.post(),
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
  chatTurnTopic: (_chat: string, turn: string) => `turn:${turn}`,
  events: {
    subscribe: (topic: string) => {
      db.topics.push(topic);
      return () => db.topics.splice(db.topics.indexOf(topic), 1);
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

import { ChatConversation, type ConversationHost } from "./conversation";

const msg = (id: string): Msg => ({
  id,
  role: "user",
  text: `text ${id}`,
  created_at: "2026-01-01T00:00:00Z",
});
const chat = {
  id: "c1",
  agent_type: "helper",
  title: "",
  status: "idle",
  updated_at: "",
} as const;
const flush = () => new Promise((r) => setTimeout(r, 0));

let conv: ChatConversation | null = null;
function mount(extra: Partial<ConversationHost> = {}): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  conv = new ChatConversation(host, {
    chat: { ...chat },
    agent: "helper",
    commands: [],
    pickAgent: false,
    ...extra,
  });
  return host;
}
const shown = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>(".cx-feed [data-id]")].map((e) => e.dataset.id);
const composer = (host: HTMLElement) => host.querySelector("textarea") as HTMLTextAreaElement;
const send = (host: HTMLElement, text: string) => {
  composer(host).value = text;
  composer(host).dispatchEvent(new Event("input"));
  host.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
};

beforeEach(() => {
  db.topics = [];
  db.messages = () => Promise.resolve([]);
  db.post = () => Promise.resolve({});
});
afterEach(() => {
  conv?.destroy();
  conv = null;
  document.body.innerHTML = "";
});

describe("ChatConversation when answers come late", () => {
  it("paints the last read, not the last answer", async () => {
    const waiting: Array<(m: Msg[]) => void> = [];
    db.messages = () => new Promise((r) => waiting.push(r));
    const host = mount();
    void conv?.load();
    void conv?.load();
    waiting[1]([msg("new")]);
    await flush();
    waiting[0]([msg("old")]);
    await flush();
    expect(shown(host)).toEqual(["new"]);
  });

  it("follows no turn once it was closed, though its message is still sent", async () => {
    let answer = (_v: unknown): void => undefined;
    db.post = () => new Promise((r) => (answer = r));
    const host = mount();
    await conv?.load();
    send(host, "hello");
    conv?.destroy();
    answer({ message: msg("m1") });
    await flush();
    expect(db.topics).toEqual([]);
  });

  it("keeps the message on screen when the suggestions come after it", async () => {
    let suggest = (_v: string[]): void => undefined;
    const host = mount({
      chat: null,
      suggestions: () => new Promise((r) => (suggest = r)),
      createChat: () => Promise.resolve({ ...chat }),
    });
    void conv?.load();
    await flush();
    db.post = () => new Promise(() => undefined);
    send(host, "hello");
    await flush();
    suggest(["Try this"]);
    await flush();
    expect(host.querySelector("[data-part=user]")?.textContent).toContain("hello");
    expect(host.querySelector("[data-cx-sugg]")).toBeNull();
  });
});

describe("ChatConversation when it cannot be read", () => {
  it("says so and offers to try again, and a later failure leaves the messages", async () => {
    db.messages = () => Promise.reject(new Error("offline"));
    const host = mount();
    await conv?.load();
    const retry = host.querySelector<HTMLButtonElement>('[data-cx-act="reload"]');
    expect(host.querySelector('[role="alert"]:not([hidden])')).not.toBeNull();
    db.messages = () => Promise.resolve([msg("a")]);
    retry?.click();
    await flush();
    expect(shown(host)).toEqual(["a"]);
    db.messages = () => Promise.reject(new Error("offline"));
    await conv?.load();
    expect(shown(host)).toEqual(["a"]);
  });
});

describe("ChatConversation draft", () => {
  it("is empty only after the message was sent", async () => {
    const drafts: string[] = [];
    const host = mount({ onDraft: (d) => drafts.push(d) });
    await conv?.load();
    db.post = () => Promise.reject(new Error("offline"));
    send(host, "hello");
    await flush();
    expect(drafts).toEqual(["hello"]);
    expect(composer(host).value).toBe("hello");
    db.post = () => Promise.resolve({ message: msg("m1") });
    send(host, "hello");
    await flush();
    expect(drafts.at(-1)).toBe("");
  });
});
