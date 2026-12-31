// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Action {
  id: string;
  chat_id: string;
  agent: string;
  method: string;
  path: string;
  summary: string;
  status: string;
  result_code?: number;
  created_at: string;
}
const db = vi.hoisted(() => ({
  msgs: [] as Array<{ id: string; role: string; text: string; created_at: string }>,
  actions: [] as Action[],
  posts: [] as string[],
  answer: (_path: string): Promise<unknown> => Promise.resolve({}),
}));
const subs = vi.hoisted(() => new Map<string, (f: { type: string; data: unknown }) => void>());

vi.mock("../api", () => ({
  ApiError: class extends Error {},
  api: {
    get: vi.fn((path: string) => Promise.resolve(path.endsWith("/actions") ? db.actions : db.msgs)),
    post: vi.fn((path: string) => {
      db.posts.push(path);
      return db.answer(path);
    }),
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

import { t } from "../../i18n";
import { ChatConversation } from "./conversation";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const action = (id: string, status: string, minute: number): Action => ({
  id,
  chat_id: "c1",
  agent: "helper",
  method: "DELETE",
  path: `/tasks/${id}`,
  summary: `Delete ${id}`,
  status,
  created_at: at(minute),
});
const flush = () => new Promise((r) => setTimeout(r, 0));

let conv: ChatConversation | null = null;
beforeEach(() => {
  db.msgs = [];
  db.actions = [];
  db.posts = [];
  db.answer = () => Promise.resolve({});
});
afterEach(() => {
  conv?.destroy();
  conv = null;
  document.body.innerHTML = "";
});

function find<T extends HTMLElement>(root: ParentNode, sel: string): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
}
async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  conv = new ChatConversation(host, {
    chat: { id: "c1", agent_type: "helper", title: "", status: "idle", updated_at: "" },
    agent: "helper",
    commands: [],
    pickAgent: false,
  });
  await conv.load();
  return find(host, ".cx-feed");
}
const groups = (feed: HTMLElement) => [...feed.querySelectorAll<HTMLElement>(".cx-asks")];
const rows = (root: ParentNode, status: string) =>
  [...root.querySelectorAll<HTMLElement>(`.cx-ask[data-status="${status}"]`)].map(
    (r) => r.dataset.actionId,
  );
const button = (feed: HTMLElement, id: string, act: string) =>
  find<HTMLButtonElement>(feed, `[data-action-id="${id}"] [data-cx-act="${act}"]`);
const settledLine = (root: ParentNode) =>
  root.querySelector(".cx-asks-settled > summary")?.textContent;

describe("ChatConversation asks", () => {
  it("folds consecutive settled asks into one line and starts a new card after a message", async () => {
    db.msgs = [
      { id: "m1", role: "user", text: "hi", created_at: at(1) },
      { id: "m2", role: "user", text: "more", created_at: at(10) },
    ];
    db.actions = [
      action("a", "confirmed", 2),
      action("b", "confirmed", 3),
      action("c", "canceled", 4),
      action("d", "confirmed", 11),
    ];
    const [first, second, ...rest] = groups(await mount());
    expect(rest).toEqual([]);
    expect(settledLine(first)).toBe(
      `${t("chat.actions.confirmed_many", { count: 2 })} · ${t("chat.actions.canceled_many", { count: 1 })}`,
    );
    expect(find<HTMLDetailsElement>(first, ".cx-asks-settled").open).toBe(false);
    expect(rows(second, "confirmed")).toEqual(["d"]);
    expect(settledLine(second)).toBeUndefined();
  });

  it("keeps pending and failed asks out of the fold", async () => {
    db.actions = [
      action("a", "confirmed", 1),
      action("b", "confirmed", 2),
      { ...action("c", "failed", 3), result_code: 500 },
      action("d", "pending", 4),
      action("e", "pending", 5),
    ];
    const [card] = groups(await mount());
    expect(card.dataset.status).toBe("pending");
    expect(find(card, ".callout-warn .callout-title").textContent).toBe(
      t("chat.actions.asks_many", { agent: "helper", count: 2 }),
    );
    expect(rows(find(card, ".cx-asks-settled"), "confirmed")).toEqual(["a", "b"]);
    expect(find(card, ".cx-ask-why").textContent).toBe(t("chat.actions.failed", { status: 500 }));
    for (const id of ["c", "d", "e"])
      expect(find(card, `[data-action-id="${id}"]`).closest(".cx-asks-settled")).toBeNull();
    expect(rows(find(card, ".callout-danger"), "failed")).toEqual(["c"]);
    expect(rows(find(card, ".callout-warn"), "pending")).toEqual(["d", "e"]);
  });

  it("joins an ask that arrives next to another, and keeps what the person opened", async () => {
    db.actions = [action("a", "pending", 1)];
    const feed = await mount();
    find<HTMLDetailsElement>(feed, 'details[data-ask="a"]').open = true;
    subs.get("chat")?.({
      type: "action_pending",
      data: { chat_id: "c1", action: action("b", "pending", 2) },
    });
    expect(groups(feed)).toHaveLength(1);
    expect(rows(feed, "pending")).toEqual(["a", "b"]);
    expect(find<HTMLDetailsElement>(feed, 'details[data-ask="a"]').open).toBe(true);
    expect(find<HTMLDetailsElement>(feed, 'details[data-ask="b"]').open).toBe(false);
  });

  it("decides each ask once: not on a double click, nor while its request is on its way", async () => {
    db.actions = [action("a", "pending", 1), action("b", "pending", 2)];
    const feed = await mount();
    let release = (_a: unknown): void => undefined;
    db.answer = () => new Promise((r) => (release = r));
    button(feed, "a", "confirm").click();
    expect(button(feed, "a", "confirm").disabled).toBe(true);
    expect(button(feed, "a", "cancel").disabled).toBe(true);
    expect(button(feed, "b", "confirm").disabled).toBe(false);
    button(feed, "b", "confirm").dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 2 }),
    );
    expect(db.posts).toEqual(["/chats/c1/actions/a/confirm"]);
    release(action("a", "confirmed", 1));
    await flush();
    expect(rows(feed, "confirmed")).toEqual(["a"]);
    expect(rows(feed, "pending")).toEqual(["b"]);
  });

  it("gives the buttons back when the request fails", async () => {
    db.actions = [action("a", "pending", 1)];
    const feed = await mount();
    db.answer = () => Promise.reject(new Error("offline"));
    button(feed, "a", "cancel").click();
    await flush();
    expect(button(feed, "a", "confirm").disabled).toBe(false);
  });
});
