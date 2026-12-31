// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { setDraftOwner } from "../draft-owner";
import { ChatDraft } from "./draft";

beforeEach(() => {
  sessionStorage.clear();
  document.cookie = "octopus_csrf=one";
  setDraftOwner("one", "u1/w1");
});

describe("ChatDraft", () => {
  it("gives each chat back only its own text, also to a page loaded later", () => {
    new ChatDraft("a").save("half a question");
    expect(new ChatDraft("b").text).toBe("");
    expect(new ChatDraft("a").text).toBe("half a question");
  });

  it("keeps the text of a chat that does not exist yet", () => {
    new ChatDraft("").save("for a new chat");
    expect(new ChatDraft("").text).toBe("for a new chat");
  });

  it("forgets the text once it was sent", () => {
    const d = new ChatDraft("a");
    d.save("sent");
    d.save("");
    expect(new ChatDraft("a").text).toBe("");
  });

  it("does not drop what was typed since by whoever opened the chat again", () => {
    const sending = new ChatDraft("a");
    sending.save("first");
    new ChatDraft("a").save("second");
    sending.save("");
    expect(new ChatDraft("a").text).toBe("second");
  });

  it("goes with the chat its first message creates, until that message is sent", () => {
    const d = new ChatDraft("");
    d.save("hello");
    d.moveTo("a");
    expect(new ChatDraft("").text).toBe("");
    expect(new ChatDraft("a").text).toBe("hello");
    d.save("");
    expect(new ChatDraft("a").text).toBe("");
  });
});
