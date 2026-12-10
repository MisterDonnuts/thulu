import { describe, expect, it } from "vitest";
import { readingChat } from "./reading";
import { ChatUnread, UNREAD_KEY, type UnreadStorage } from "./unread";

function memory(
  initial: Record<string, string> = {},
): UnreadStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: (k) => data.get(k) ?? null,
    set: (k, v) => (v === null ? data.delete(k) : data.set(k, v)),
  };
}

describe("ChatUnread", () => {
  it("counts the agent's messages in chats nobody is looking at", () => {
    const store = memory();
    const u = new ChatUnread(store);
    expect(u.added("c1", "assistant", null)).toBe(true);
    expect(u.added("c1", "assistant", null)).toBe(true);
    expect(u.added("c1", "user", null)).toBe(false);
    expect(u.added("c2", "assistant", "c2")).toBe(false);
    expect(u.total()).toBe(2);
    expect(JSON.parse(store.data.get(UNREAD_KEY) ?? "{}")).toEqual({ c1: 2 });
  });

  it("leaves out a chat a view shows outside the panel, while it shows it", () => {
    const u = new ChatUnread(memory());
    const release = readingChat("rec-chat");
    expect(u.added("rec-chat", "assistant", null)).toBe(false);
    expect(u.has("rec-chat")).toBe(false);
    release();
    expect(u.added("rec-chat", "assistant", null)).toBe(true);
  });

  it("drops a deleted chat's count, and the ones of chats the panel no longer lists", () => {
    const store = memory({ [UNREAD_KEY]: JSON.stringify({ gone: 1, kept: 2, deleted: 3 }) });
    const u = new ChatUnread(store);
    expect(u.total()).toBe(6);
    expect(u.clear("deleted")).toBe(true);
    expect(u.clear("deleted")).toBe(false);
    expect(u.keepOnly(["kept", "other"])).toBe(true);
    expect(u.keepOnly(["kept"])).toBe(false);
    expect(u.total()).toBe(2);
    expect(JSON.parse(store.data.get(UNREAD_KEY) ?? "{}")).toEqual({ kept: 2 });
    expect(new ChatUnread(store).total()).toBe(2);
  });

  it("starts over from a broken entry", () => {
    expect(new ChatUnread(memory({ [UNREAD_KEY]: "{nope" })).total()).toBe(0);
  });
});
