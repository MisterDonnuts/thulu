// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDraftOwner } from "./draft-owner";
import { forgetHeldDrafts, readDraft, saveDraft } from "./drafts";
import { StaleText, type TextConflict } from "./edit-conflict";
import { textSaver, type SaveState } from "./text-saver";

const KEY = "brief.t1";

function setup() {
  const sent: string[] = [];
  const states: SaveState[] = [];
  const bases: string[] = [];
  const conflicts: TextConflict[] = [];
  const answers: Array<{
    ok: (version?: string) => void;
    fail: () => void;
    stale: (current: string, version: string) => void;
  }> = [];
  const saver = textSaver({
    key: KEY,
    save: (text, base) => {
      sent.push(text);
      bases.push(base);
      return new Promise<string>((resolve, reject) =>
        answers.push({
          ok: (version = "") => resolve(version),
          fail: () => reject(new Error("offline")),
          stale: (current, version) => reject(new StaleText({ current, version })),
        }),
      );
    },
    onState: (s) => states.push(s),
    onConflict: (c) => conflicts.push(c),
  });
  return { saver, sent, bases, states, conflicts, answers };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("textSaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    document.cookie = "octopus_csrf=one";
    setDraftOwner("one", "u1/w1");
  });
  afterEach(() => vi.useRealTimers());

  it("saves a moment after the last stroke and forgets the draft", async () => {
    const { saver, sent, states, answers } = setup();
    saver.start("old");
    saver.edit("old a");
    await vi.advanceTimersByTimeAsync(500);
    saver.edit("old ab");
    await vi.advanceTimersByTimeAsync(799);
    expect(sent).toEqual([]);
    expect(readDraft(KEY)).toBe("old ab");
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["old ab"]);
    answers[0].ok();
    await settle();
    expect(readDraft(KEY)).toBe("");
    expect(states).toEqual(["idle", "dirty", "dirty", "saving", "saved"]);
    expect(saver.isDirty()).toBe(false);
  });

  it("sends what was typed during a save when the editor closes", async () => {
    const { saver, sent, answers } = setup();
    saver.start("");
    saver.edit("one");
    await vi.advanceTimersByTimeAsync(800);
    saver.edit("one two");
    saver.close();
    expect(sent).toEqual(["one"]);
    answers[0].ok();
    await settle();
    expect(sent).toEqual(["one", "one two"]);
    answers[1].ok();
    await settle();
    expect(readDraft(KEY)).toBe("");
  });

  it("keeps the draft when the last save fails, and reports nothing to a closed editor", async () => {
    const { saver, sent, states, answers } = setup();
    saver.start("");
    saver.edit("one");
    saver.close();
    const before = states.length;
    answers[0].fail();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual(["one"]);
    expect(readDraft(KEY)).toBe("one");
    expect(states).toHaveLength(before);
  });

  it("tries again after a failure", async () => {
    const { saver, sent, states, answers } = setup();
    saver.start("");
    saver.edit("one");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].fail();
    await settle();
    expect(states.at(-1)).toBe("error");
    await vi.advanceTimersByTimeAsync(2500);
    expect(sent).toEqual(["one", "one"]);
    answers[1].ok();
    expect(await saver.flush()).toBe(true);
  });

  it("flushes the newest text after the save on its way", async () => {
    const { saver, sent, answers } = setup();
    saver.start("");
    saver.edit("one");
    await vi.advanceTimersByTimeAsync(800);
    saver.edit("one two");
    const done = saver.flush();
    answers[0].ok();
    await settle();
    answers[1].ok();
    expect(await done).toBe(true);
    expect(sent).toEqual(["one", "one two"]);
  });

  it("shows a kept draft as unsaved without sending it by itself", async () => {
    const { saver, sent, states } = setup();
    saveDraft(KEY, "mine");
    saver.start("theirs", readDraft(KEY));
    await vi.advanceTimersByTimeAsync(10_000);
    expect([sent, states, saver.isDirty()]).toEqual([[], ["error"], true]);
  });

  it("leaves a newer editor's draft alone", async () => {
    const { saver, answers } = setup();
    saver.start("");
    saver.edit("one");
    saver.close();
    saveDraft(KEY, "one, from the editor opened later");
    answers[0].ok();
    await settle();
    saver.edit("one with a late image");
    expect(readDraft(KEY)).toBe("one, from the editor opened later");
  });

  async function unsavedDraft() {
    const { saver, answers } = setup();
    saver.start("old");
    saver.edit("old mine");
    saver.close();
    answers[0].fail();
    await settle();
    expect(readDraft(KEY)).toBe("old mine");
  }

  it("does not send a draft nobody touched when the editor closes", async () => {
    await unsavedDraft();
    const { saver, sent } = setup();
    saver.start("old", readDraft(KEY));
    expect(saver.outdated()).toBe(false);
    saver.close();
    await settle();
    expect(sent).toEqual([]);
    expect(readDraft(KEY)).toBe("old mine");
  });

  it("goes on saving a draft whose text underneath is the same", async () => {
    await unsavedDraft();
    const { saver, sent } = setup();
    saver.start("old", readDraft(KEY));
    saver.edit("old mine too");
    await vi.advanceTimersByTimeAsync(800);
    expect(sent).toEqual(["old mine too"]);
  });

  it("does not call it changed when the save that failed here had reached the daemon", async () => {
    const first = setup();
    first.saver.start("old");
    first.saver.edit("old a");
    await vi.advanceTimersByTimeAsync(800);
    first.saver.edit("old ab");
    const { saver } = setup();
    saver.start("old a", readDraft(KEY));
    expect(saver.outdated()).toBe(false);
  });

  it("tells that the text changed underneath, and sends nothing until told to replace it", async () => {
    await unsavedDraft();
    const { saver, sent, states, answers } = setup();
    saver.start("theirs", readDraft(KEY));
    expect([saver.outdated(), states]).toEqual([true, ["error"]]);
    saver.edit("old mine, longer");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await saver.flush()).toBe(false);
    saver.close();
    await settle();
    expect(sent).toEqual([]);

    const again = setup();
    again.saver.start("theirs", readDraft(KEY));
    expect([readDraft(KEY), again.saver.outdated()]).toEqual(["old mine, longer", true]);
    const done = again.saver.replace();
    again.answers[0].ok();
    expect(await done).toBe(true);
    expect([again.sent, again.saver.outdated(), readDraft(KEY)]).toEqual([
      ["old mine, longer"],
      false,
      "",
    ]);
    expect(answers).toEqual([]);
  });

  it("goes back to the text underneath when the draft is given up", async () => {
    await unsavedDraft();
    const { saver, sent } = setup();
    saver.start("theirs", readDraft(KEY));
    saver.edit("theirs");
    expect([await saver.flush(), saver.outdated(), readDraft(KEY)]).toEqual([true, false, ""]);
    expect(sent).toEqual([]);
  });

  it("saves each text over the version the last save left", async () => {
    const { saver, bases, answers } = setup();
    saver.start("old", "old", "v1");
    saver.edit("old a");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].ok("v2");
    await settle();
    saver.edit("old ab");
    await vi.advanceTimersByTimeAsync(800);
    expect(bases).toEqual(["v1", "v2"]);
  });

  it("keeps a refused text and sends nothing more until the person decides", async () => {
    const { saver, sent, bases, states, conflicts, answers } = setup();
    saver.start("old", "old", "v1");
    saver.edit("mine");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].stale("theirs", "v2");
    await settle();
    expect([saver.outdated(), states.at(-1), readDraft(KEY)]).toEqual([true, "error", "mine"]);
    expect(conflicts).toEqual([{ current: "theirs", version: "v2" }]);
    saver.edit("mine, longer");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual(["mine"]);

    const done = saver.replace();
    answers[1].ok("v3");
    expect(await done).toBe(true);
    expect([sent.at(-1), bases.at(-1), saver.outdated(), readDraft(KEY)]).toEqual([
      "mine, longer",
      "v2",
      false,
      "",
    ]);
  });

  it("takes the other version without saving anything", async () => {
    const { saver, sent, states, answers } = setup();
    saver.start("old", "old", "v1");
    saver.edit("mine");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].stale("theirs", "v2");
    await settle();
    saver.edit("theirs");
    expect([saver.outdated(), states.at(-1), readDraft(KEY)]).toEqual([false, "idle", ""]);
    expect([await saver.flush(), sent]).toEqual([true, ["mine"]]);
  });

  it("asks again when the text changes once more before mine is kept", async () => {
    const { saver, conflicts, answers } = setup();
    saver.start("old", "old", "v1");
    saver.edit("mine");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].stale("theirs", "v2");
    await settle();
    const done = saver.replace();
    answers[1].stale("a third one", "v3");
    expect(await done).toBe(false);
    expect([saver.outdated(), conflicts.length]).toEqual([true, 2]);
  });

  it("does not take its own save, whose answer was lost, for somebody else's", async () => {
    const { saver, sent, bases, conflicts, answers } = setup();
    saver.start("old", "old", "v1");
    saver.edit("mine");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].fail();
    await settle();
    saver.edit("mine, longer");
    const done = saver.flush();
    answers[1].stale("mine", "v2");
    await settle();
    answers[2].ok("v3");
    expect(await done).toBe(true);
    expect([sent.at(-1), bases.at(-1), conflicts]).toEqual(["mine, longer", "v2", []]);
  });

  it("calls a return to an older text a change", async () => {
    const { saver, conflicts, answers } = setup();
    saver.start("old", "old", "v1");
    saver.edit("mine");
    await vi.advanceTimersByTimeAsync(800);
    answers[0].ok("v2");
    await settle();
    saver.edit("mine, longer");
    await vi.advanceTimersByTimeAsync(800);
    answers[1].stale("old", "v1");
    await settle();
    expect([saver.outdated(), conflicts.length]).toEqual([true, 1]);
  });

  it("keeps the text refused after the editor closed, also one held out of storage", async () => {
    const { saver, conflicts, answers } = setup();
    const secret = "password: hunter2-hunter2";
    saver.start("old", "old", "v1");
    saver.edit(secret);
    saver.close();
    forgetHeldDrafts();
    expect(readDraft(KEY)).toBe("");
    answers[0].stale("theirs", "v2");
    await settle();
    expect([readDraft(KEY), conflicts.length]).toEqual([secret, 1]);
  });
});
