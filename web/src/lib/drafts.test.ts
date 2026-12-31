// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_KEY, setDraftOwner } from "./draft-owner";
import { dropDraft, forgetHeldDrafts, readDraft, saveDraft } from "./drafts";

const stored = () =>
  JSON.stringify(
    Object.fromEntries(Object.entries({ ...sessionStorage }).filter(([k]) => k !== OWNER_KEY)),
  );
function signIn(session: string, user: string, workspace: string) {
  document.cookie = `octopus_csrf=${session}`;
  setDraftOwner(session, `${user}/${workspace}`);
}

beforeEach(() => {
  sessionStorage.clear();
  forgetHeldDrafts();
  signIn("one", "u1", "w1");
});
afterEach(() => vi.restoreAllMocks());

describe("drafts", () => {
  it("keeps one text per key until it is dropped", () => {
    saveDraft("thread.a", "first");
    saveDraft("thread.b", "second");
    forgetHeldDrafts();
    expect(readDraft("thread.a")).toBe("first");
    dropDraft("thread.a");
    expect(readDraft("thread.a")).toBe("");
    expect(readDraft("thread.b")).toBe("second");
  });

  it("never stores a text that looks like a secret, and removes what was stored before it", () => {
    saveDraft("thread.a", "the password is");
    saveDraft("thread.a", "the password is example99x");
    expect(readDraft("thread.a")).toBe("the password is example99x");
    expect(stored()).toBe("{}");
    forgetHeldDrafts();
    expect(readDraft("thread.a")).toBe("");
  });

  it("never stores what its caller calls secret", () => {
    saveDraft("question.a", "blue", { secret: true });
    expect(readDraft("question.a")).toBe("blue");
    expect(stored()).toBe("{}");
  });

  it("stores the text again once the secret is gone from it", () => {
    saveDraft("thread.a", "contraseña: ejemplo2026");
    saveDraft("thread.a", "it is in Credentials");
    forgetHeldDrafts();
    expect(readDraft("thread.a")).toBe("it is in Credentials");
  });

  it("holds the text while there is no storage", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    saveDraft("thread.a", "first");
    expect(readDraft("thread.a")).toBe("first");
  });

  it("forgets only the task's own held texts when a task closes", () => {
    saveDraft("thread.a", "the password is example99x");
    saveDraft("chat.c1", "the password is example99y");
    saveDraft("new-task.b.s", "the password is example99z");
    forgetHeldDrafts();
    expect(["thread.a", "chat.c1", "new-task.b.s"].map(readDraft)).toEqual([
      "",
      "the password is example99y",
      "the password is example99z",
    ]);
  });

  it("gives back a text only to the person and workspace it was typed in", () => {
    saveDraft("chat.new", "for the first workspace");
    signIn("two", "u1", "w2");
    expect(readDraft("chat.new")).toBe("");
    signIn("three", "u1", "w1");
    expect(readDraft("chat.new")).toBe("for the first workspace");
    signIn("four", "u2", "w1");
    expect([readDraft("chat.new"), stored()]).toEqual(["", "{}"]);
  });
});

describe("drafts of a page just loaded", () => {
  const answer = (body: unknown) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  async function load(session: string, o: { me?: unknown; dev?: boolean } = {}) {
    vi.resetModules();
    document.cookie = session ? `octopus_csrf=${session}` : "octopus_csrf=; Max-Age=0";
    const calls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      calls.push(new URL(url).pathname);
      if (url.endsWith("/auth/config"))
        return answer({ dev_mode: o.dev === true, dev_session: o.dev === true });
      if (url.endsWith("/auth/me") && o.me) return answer(o.me);
      return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
    });
    const auth = await import("./auth");
    return { ...(await import("./drafts")), logout: auth.logout, calls };
  }
  const as = (user: string, workspace: string) => ({
    me: { user: { id: user }, workspace_id: workspace },
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the draft at once while the session is the same", async () => {
    saveDraft("chat.new", "mine");
    const { readDraft: read, calls } = await load("one", as("u1", "w1"));
    expect([read("chat.new"), calls]).toEqual(["mine", []]);
  });

  it("shows nothing until it is known who signed in after the session expired", async () => {
    saveDraft("chat.new", "mine");
    const same = await load("new", as("u1", "w1"));
    expect(same.readDraft("chat.new")).toBe("");
    await same.draftsReady();
    expect(same.readDraft("chat.new")).toBe("mine");

    const other = await load("newer", as("u2", "w1"));
    expect(other.readDraft("chat.new")).toBe("");
    await other.draftsReady();
    expect([other.readDraft("chat.new"), stored()]).toEqual(["", "{}"]);
  });

  it("keeps what is typed before that is known", async () => {
    saveDraft("chat.a", "older");
    const page = await load("new", as("u1", "w1"));
    page.saveDraft("chat.new", "typed early");
    page.dropDraft("chat.a");
    expect([page.readDraft("chat.new"), stored().includes("typed early")]).toEqual([
      "typed early",
      false,
    ]);
    await page.draftsReady();
    expect([page.readDraft("chat.new"), page.readDraft("chat.a")]).toEqual([
      "typed early",
      "older",
    ]);
    expect(stored()).toContain("typed early");
  });

  it("asks once, not on every stroke, when the daemon cannot tell", async () => {
    const page = await load("new");
    for (const text of ["a", "ab", "abc"]) {
      page.saveDraft("chat.new", text);
      await page.draftsReady();
    }
    expect(page.calls.filter((c) => c === "/auth/me").length).toBeLessThanOrEqual(2);
    expect([page.readDraft("chat.new"), stored()]).toEqual(["abc", "{}"]);
  });

  it("keeps the drafts of a session without a user", async () => {
    const page = await load("dev", { dev: true });
    await page.draftsReady();
    page.saveDraft("chat.new", "on my machine");
    const again = await load("dev", { dev: true });
    expect(again.readDraft("chat.new")).toBe("on my machine");
  });

  it("forgets everything on sign-out", async () => {
    saveDraft("chat.new", "mine");
    const page = await load("one", as("u1", "w1"));
    await page.logout();
    expect([page.readDraft("chat.new"), stored()]).toEqual(["", "{}"]);
  });

  it("removes what was saved without an owner", async () => {
    sessionStorage.setItem("octopus.draft.chat.new", "whose?");
    const page = await load("one", as("u1", "w1"));
    expect([page.readDraft("chat.new"), stored()]).toEqual(["", "{}"]);
  });
});
