import { describe, expect, it } from "vitest";

import {
  FOLDED_REPLIES,
  groupThreads,
  inflightMentions,
  resumesOnReply,
  sentToAgent,
  THREAD_SENT_KEY,
  visibleReplies,
} from "./threads";

describe("groupThreads", () => {
  it("puts each reply under its root, roots in order", () => {
    const threads = groupThreads([
      { id: "a" },
      { id: "b" },
      { id: "a1", parent_id: "a" },
      { id: "b1", parent_id: "b" },
      { id: "a2", parent_id: "a" },
    ]);
    expect(threads.map((t) => [t.root.id, ...t.replies.map((r) => r.id)])).toEqual([
      ["a", "a1", "a2"],
      ["b", "b1"],
    ]);
  });

  it("keeps a reply whose root is not in the list", () => {
    const threads = groupThreads([{ id: "x1", parent_id: "hidden" }]);
    expect(threads).toEqual([{ root: { id: "x1", parent_id: "hidden" }, replies: [] }]);
  });
});

describe("visibleReplies", () => {
  const replies = ["r1", "r2", "r3", "r4", "r5"];

  it("folds all but the latest replies", () => {
    expect(visibleReplies(replies, false)).toEqual({
      shown: replies.slice(replies.length - FOLDED_REPLIES),
      hidden: replies.length - FOLDED_REPLIES,
    });
  });

  it("shows everything when expanded or short", () => {
    expect(visibleReplies(replies, true)).toEqual({ shown: replies, hidden: 0 });
    expect(visibleReplies(["r1"], false)).toEqual({ shown: ["r1"], hidden: 0 });
  });

  it("folds a resolved thread to the reply that settled it", () => {
    expect(visibleReplies(["r1", "r2", "r3"], false, true)).toEqual({ shown: ["r3"], hidden: 2 });
    expect(visibleReplies(["r1", "r2", "r3"], true, true)).toEqual({
      shown: ["r1", "r2", "r3"],
      hidden: 0,
    });
  });
});

describe("inflightMentions", () => {
  it("lists runs that started and did not finish, with their thread", () => {
    const got = inflightMentions([
      { kind: "mention_started", ref_id: "i1", payload: { agent: "devops", thread_id: "a" } },
      {
        kind: "mention_started",
        ref_id: "i2",
        actor: "agent:reviewer",
        payload: { thread_id: "b" },
      },
      { kind: "mention_started", ref_id: "i3", payload: { agent: "manager" } },
      { kind: "mention_finished", ref_id: "i1" },
      { kind: "stage_changed", ref_id: "i2" },
    ]);
    expect(got).toEqual([
      { agent: "reviewer", thread: "b" },
      { agent: "manager", thread: "" },
    ]);
  });
});

describe("sentToAgent", () => {
  it("holds while the sent note is the thread's last word", () => {
    const note = { key: THREAD_SENT_KEY };
    expect(sentToAgent({ replies: [] })).toBe(false);
    expect(sentToAgent({ replies: [{}, note] })).toBe(true);
    expect(sentToAgent({ replies: [note, {}] })).toBe(false);
  });
});

describe("resumesOnReply", () => {
  const stop = { kind: "decision", thread_id: "r1" };
  it("resumes from the stop the task waits on", () => {
    expect(
      resumesOnReply({ rootID: "r1", attention: stop, running: false, agent: "verifier" }),
    ).toBe(true);
  });
  it("leaves every other thread a plain reply", () => {
    const base = { rootID: "r1", attention: stop, running: false, agent: "verifier" };
    expect(resumesOnReply({ ...base, rootID: "r2" })).toBe(false);
    expect(resumesOnReply({ ...base, running: true })).toBe(false);
    expect(resumesOnReply({ ...base, agent: "" })).toBe(false);
    expect(resumesOnReply({ ...base, attention: null })).toBe(false);
    expect(resumesOnReply({ ...base, attention: { kind: "question", thread_id: "r1" } })).toBe(
      false,
    );
    expect(resumesOnReply({ ...base, attention: { kind: "approval", thread_id: "r1" } })).toBe(
      false,
    );
  });
});
