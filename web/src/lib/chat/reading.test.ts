import { describe, expect, it, vi } from "vitest";
import { isReadingChat, onReadingChat, readingChat } from "./reading";

describe("readingChat", () => {
  it("holds the chat as read until every view that shows it lets go", () => {
    const a = readingChat("c1");
    const b = readingChat("c1");
    expect(isReadingChat("c1")).toBe(true);
    a();
    a();
    expect(isReadingChat("c1")).toBe(true);
    b();
    expect(isReadingChat("c1")).toBe(false);
  });

  it("tells the panel when a view starts showing a chat", () => {
    const seen = vi.fn();
    const off = onReadingChat(seen);
    const release = readingChat("c2");
    expect(seen).toHaveBeenCalledWith("c2");
    off();
    readingChat("c3")();
    expect(seen).toHaveBeenCalledTimes(1);
    release();
  });

  it("ignores a view with no chat yet", () => {
    readingChat("")();
    expect(isReadingChat("")).toBe(false);
  });
});
