// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Msg {
  id: string;
  role: string;
  text: string;
  created_at: string;
  metadata?: Record<string, string>;
}
interface Action {
  id: string;
  chat_id: string;
  agent: string;
  summary: string;
  status: string;
  created_at: string;
}
const db = vi.hoisted(() => ({
  msgs: [] as Msg[],
  actions: [] as Action[],
  asked: [] as string[],
  fail: false,
  failActions: false,
  reconnect: (): void => undefined,
  posts: [] as unknown[],
}));
const subs = vi.hoisted(() => new Map<string, (f: { type: string; data: unknown }) => void>());

vi.mock("../api", () => ({
  ApiError: class extends Error {},
  api: {
    get: vi.fn((path: string) => {
      if (path.endsWith("/actions"))
        return db.failActions ? Promise.reject(new Error("offline")) : Promise.resolve(db.actions);
      db.asked.push(path);
      if (db.fail) return Promise.reject(new Error("offline"));
      const q = new URL(path, "http://x").searchParams;
      const before = q.get("before");
      const end = before ? db.msgs.findIndex((m) => m.id === before) : db.msgs.length;
      return Promise.resolve(db.msgs.slice(Math.max(0, end - Number(q.get("limit"))), end));
    }),
    post: vi.fn((_path: string, body: unknown) => {
      db.posts.push(body);
      return Promise.resolve({});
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
    onReconnect: (fn: () => void) => {
      db.reconnect = fn;
      return () => undefined;
    },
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

import { ChatConversation } from "./conversation";

const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString();
const history = (n: number): Msg[] =>
  Array.from({ length: n }, (_, i): Msg => ({
    id: `m${i}`,
    role: i % 2 ? "assistant" : "user",
    text: `text ${i}`,
    created_at: at(i),
    metadata: i % 2 ? { turn_id: `m${i - 1}` } : {},
  }));
const action = (id: string, status: string, minute: number): Action => ({
  id,
  chat_id: "c1",
  agent: "helper",
  summary: id,
  status,
  created_at: new Date(Date.parse(at(minute)) + 1000).toISOString(),
});
const flush = () => new Promise((r) => setTimeout(r, 0));

let conv: ChatConversation | null = null;
beforeEach(() =>
  Object.assign(db, {
    msgs: [],
    actions: [],
    asked: [],
    fail: false,
    failActions: false,
    posts: [],
  }),
);
afterEach(() => {
  conv?.destroy();
  conv = null;
  document.body.innerHTML = "";
});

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
  return host.querySelector<HTMLElement>(".cx-feed") as HTMLElement;
}
const ids = (feed: HTMLElement) =>
  [...feed.children].map(
    (e) =>
      (e as HTMLElement).dataset.id ??
      e.querySelector<HTMLElement>("[data-action-id]")?.dataset.actionId ??
      e.className,
  );
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `m${from + i}`);
const older = (feed: HTMLElement) =>
  feed.querySelector<HTMLButtonElement>('[data-cx-act="older"]') as HTMLButtonElement;

describe("ChatConversation paging", () => {
  it("opens on the last page and walks back to the first message, in order", async () => {
    db.msgs = history(70);
    const feed = await mount();
    expect(ids(feed)).toEqual(["cx-older", ...range(40, 70)]);
    older(feed).click();
    await flush();
    expect(ids(feed)).toEqual(["cx-older", ...range(10, 70)]);
    older(feed).click();
    await flush();
    expect(ids(feed)).toEqual(range(0, 70));
    expect(db.asked).toHaveLength(3);
  });

  it("offers nothing earlier when the whole chat fits in a page", async () => {
    db.msgs = history(30);
    const feed = await mount();
    expect(ids(feed)).toEqual(range(0, 30));
  });

  it("asks once while a page is on its way, and again after a failure", async () => {
    db.msgs = history(70);
    const feed = await mount();
    feed.dispatchEvent(new Event("scroll"));
    Object.defineProperty(feed, "scrollHeight", { value: 5000, configurable: true });
    feed.scrollTop = 100;
    db.fail = true;
    feed.dispatchEvent(new Event("scroll"));
    feed.dispatchEvent(new Event("scroll"));
    expect(older(feed).disabled).toBe(true);
    await flush();
    expect(db.asked).toHaveLength(2);
    expect(older(feed).disabled).toBe(false);
    db.fail = false;
    older(feed).click();
    await flush();
    expect(ids(feed)).toEqual(["cx-older", ...range(10, 70)]);
  });

  it("keeps a pending action at the end whatever its date, and decided ones in their place", async () => {
    db.msgs = history(70);
    db.actions = [
      action("waiting", "pending", 20),
      action("done", "confirmed", 30),
      action("recent", "confirmed", 50),
    ];
    const feed = await mount();
    expect(ids(feed).slice(0, 2)).toEqual(["cx-older", "m40"]);
    expect(ids(feed).slice(-2)).toEqual(["m69", "waiting"]);
    expect(ids(feed)).not.toContain("done");
    expect(ids(feed)[ids(feed).indexOf("recent") - 1]).toBe("m50");
    older(feed).click();
    await flush();
    const now = ids(feed);
    expect(now.filter((x) => x === "waiting")).toHaveLength(1);
    expect(now.at(-1)).toBe("waiting");
    expect(now[now.indexOf("done") - 1]).toBe("m30");
  });

  it("keeps the pages already read when the connection comes back", async () => {
    db.msgs = history(100);
    const feed = await mount();
    older(feed).click();
    await flush();
    db.reconnect();
    await flush();
    await flush();
    expect(ids(feed)).toEqual(["cx-older", ...range(40, 100)]);
  });

  it("adds new messages at the end after paging", async () => {
    db.msgs = history(70);
    const feed = await mount();
    older(feed).click();
    await flush();
    const m = { id: "new", role: "assistant", text: "hi", created_at: at(99) };
    subs.get("chat")?.({ type: "message_added", data: { chat_id: "c1", message: m } });
    expect(ids(feed).at(-1)).toBe("new");
  });

  it("retries a failed turn whose message is on the page before", async () => {
    db.msgs = history(70);
    db.msgs[40] = {
      ...db.msgs[40],
      role: "assistant",
      text: "boom",
      metadata: { error: "true", turn_id: "m38" },
    };
    const feed = await mount();
    feed.querySelector<HTMLElement>('[data-id="m40"] [data-cx-act="retry"]')?.click();
    await flush();
    await flush();
    expect(db.posts).toEqual([expect.objectContaining({ text: "text 38" })]);
  });
});

describe("a chat whose approvals cannot be read", () => {
  const retry = (feed: HTMLElement) =>
    feed.querySelector<HTMLButtonElement>('.callout [data-cx-act="reload"]');

  it("shows its messages and says so, until a retry reads them", async () => {
    db.msgs = history(4);
    db.actions = [action("waiting", "pending", 3)];
    db.failActions = true;
    const feed = await mount();
    expect(ids(feed).slice(0, 4)).toEqual(range(0, 4));
    expect(retry(feed)).not.toBeNull();
    db.failActions = false;
    retry(feed)?.click();
    await flush();
    await flush();
    expect(retry(feed)).toBeNull();
    expect(ids(feed)).toEqual([...range(0, 4), "waiting"]);
  });

  it("keeps the approvals it already had", async () => {
    db.msgs = history(4);
    db.actions = [action("waiting", "pending", 3)];
    const feed = await mount();
    db.msgs = history(6);
    db.failActions = true;
    db.reconnect();
    await flush();
    await flush();
    expect(ids(feed).slice(0, 7)).toEqual([...range(0, 6), "waiting"]);
    expect(retry(feed)).not.toBeNull();
  });
});
