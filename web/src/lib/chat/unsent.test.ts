// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  msgs: [] as unknown[],
  queue: [] as unknown[],
  post: (_path: string, _body: unknown, _opts?: { sendKey?: string }): Promise<unknown> =>
    Promise.resolve({}),
}));
vi.mock("../api", () => ({
  ApiError: class extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
  api: {
    get: (path: string) => {
      if (path.includes("/messages")) return Promise.resolve(db.msgs);
      if (path !== "/chats/c1") return Promise.resolve([]);
      return Promise.resolve({ id: "c1", agent_type: "helper", title: "", queue: db.queue });
    },
    post: (path: string, body: unknown, opts?: { sendKey?: string }) => db.post(path, body, opts),
  },
}));
vi.mock("../auth", () => ({
  apiBase: () => "",
  authDisabled: () => Promise.resolve(false),
  sessionInfo: () => Promise.resolve({ user: { id: "u1", name: "ana" } }),
  draftOwner: () => "u1/w1",
  confirmDraftOwner: () => Promise.resolve(),
}));
vi.mock("../events", async (original) => ({
  ...(await original<typeof EventsModule>()),
  events: { subscribe: () => () => undefined, onReconnect: () => () => undefined },
}));

import type * as EventsModule from "../events";
import { ApiError } from "../api";
import { ChatConversation, type ChatInfo } from "./conversation";
import { ChatDraft } from "./draft";
import { arrived, forgetUnsent, unsentOf, withoutText, type Unsent } from "./unsent";

const flush = () => new Promise((r) => setTimeout(r, 0));
const keyOf = (id: string) => `chat-unsent.${id || "new"}`;
const refuse = () => Promise.reject(new ApiError(500, "no room"));
const mine = (id: string, text: string, author = "ana") => ({
  id,
  role: "user",
  author,
  text,
  created_at: "2026-12-01T00:00:00Z",
});

let conv: ChatConversation | null = null;
async function openChat(id = "c1", created?: Partial<ChatInfo>): Promise<ChatConversation> {
  const draft = new ChatDraft(id);
  conv = new ChatConversation(document.body, {
    chat: id
      ? ({ id, agent_type: "helper", title: "", status: "idle", queue: db.queue } as ChatInfo)
      : null,
    agent: "helper",
    commands: [],
    draft: draft.text,
    onDraft: (text) => draft.save(text),
    unsentKey: keyOf,
    createChat: () =>
      Promise.resolve({ id: "c1", agent_type: "helper", title: "", ...created } as ChatInfo),
    onCreated: (c) => draft.moveTo(c.id),
  });
  await conv.load();
  await flush();
  return conv;
}
const input = () => document.querySelector("textarea") as HTMLTextAreaElement;
const notice = () => document.querySelector('[role="alert"]:not([hidden])');
async function say(text: string): Promise<void> {
  input().value = text;
  input().dispatchEvent(new Event("input"));
  document.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
  await flush();
}
async function reloadPage(id = "c1"): Promise<void> {
  conv?.destroy();
  document.body.innerHTML = "";
  await openChat(id);
}

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  conv?.destroy();
  conv = null;
  document.body.innerHTML = "";
  Object.assign(db, { msgs: [], queue: [], post: () => Promise.resolve({}) });
});

describe("a message refused in a workspace chat", () => {
  it("is there with its error after the page is loaded again, and can be discarded", async () => {
    db.post = refuse;
    await openChat();
    await say("hello");
    await reloadPage();
    expect(input().value).toBe("hello");
    expect(notice()?.textContent).toContain("no room");
    document.querySelector<HTMLElement>('[data-cx="discard"]')?.click();
    await reloadPage();
    expect(input().value).toBe("");
    expect(notice()).toBeNull();
  });

  it("is not offered again when it is in the chat or in its queue", async () => {
    db.post = refuse;
    for (const where of ["msgs", "queue"] as const) {
      await openChat();
      await say("hello");
      db[where] = [mine("m1", "hello")];
      await reloadPage();
      expect(input().value).toBe("");
      expect(notice()).toBeNull();
      db[where] = [];
      conv?.destroy();
      document.body.innerHTML = "";
    }
  });

  it("is kept when another person wrote the same words", async () => {
    db.post = refuse;
    await openChat();
    await say("hello");
    db.msgs = [mine("m1", "hello", "luis")];
    await reloadPage();
    expect(input().value).toBe("hello");
  });

  it("sends only what was added when the daemon had the first part", async () => {
    db.post = refuse;
    await openChat();
    await say("hello");
    db.msgs = [mine("m1", "hello")];
    const post = vi.fn((_path: string, _body: unknown) => Promise.resolve({}));
    db.post = post;
    await say("hello\n\nand this");
    expect(post.mock.calls.map(([, body]) => body)).toEqual([{ text: "and this" }]);
    expect(input().value).toBe("");
  });

  it("goes again with the key of the first time, and with another one when it was changed", async () => {
    const post = vi.fn((_path: string, _body: unknown, _opts?: { sendKey?: string }) => refuse());
    db.post = post;
    await openChat();
    await say("hello");
    await reloadPage();
    await say("hello");
    await say("hello there");
    const [first, again, changed] = post.mock.calls.map(([, , opts]) => opts?.sendKey);
    expect(first).toBeTruthy();
    expect(again).toBe(first);
    expect(changed).not.toBe(first);
  });

  it("comes back after a reload when the person had left before the answer", async () => {
    let fail = (): void => undefined;
    db.post = () => new Promise((_, no) => (fail = () => no(new ApiError(500, "no room"))));
    await openChat();
    await say("hello");
    conv?.destroy();
    expect(new ChatDraft("c1").text).toBe("");
    fail();
    await flush();
    await reloadPage();
    expect(input().value).toBe("hello");
    expect(notice()).not.toBeNull();
  });

  it("follows the chat its first message created", async () => {
    db.post = refuse;
    await openChat("");
    await say("first");
    expect(unsentOf(keyOf(""))).toEqual([]);
    await reloadPage("c1");
    expect(input().value).toBe("first");
    expect(notice()).not.toBeNull();
  });

  it("goes with its chat", async () => {
    db.post = refuse;
    await openChat();
    await say("hello");
    forgetUnsent(keyOf("c1"));
    expect(unsentOf(keyOf("c1"))).toEqual([]);
  });
});

describe("arrived", () => {
  const unsent = (id: string, after: string | null): Unsent => ({
    id,
    text: "ok",
    after,
    error: "",
    boxed: true,
  });
  const ok = (id: string) => ({ id, text: "ok", mine: true });

  it("counts one message of the conversation for one unsent message", () => {
    const two = [unsent("a", "m1"), unsent("b", "m1")];
    expect(arrived(two, [ok("m1"), ok("m2")]).map((u) => u.id)).toEqual(["a"]);
    expect(arrived(two, [ok("m1"), ok("m2"), ok("m3")])).toHaveLength(2);
  });

  it("proves nothing when the conversation was not known at the time", () => {
    expect(arrived([unsent("a", null)], [ok("m1")])).toEqual([]);
  });
});

describe("withoutText", () => {
  it("takes out one whole block and leaves the rest", () => {
    expect(withoutText("one\n\ntwo\n\nthree", "two")).toBe("one\n\nthree");
    expect(withoutText("one\n\ntwo", "tw")).toBe("one\n\ntwo");
    expect(withoutText("one", "one")).toBe("");
  });
});
