// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

interface Run {
  kind: "run";
  run_id: string;
  at: string;
  agent: string;
  live: boolean;
}
const db = vi.hoisted(() => ({
  items: [] as unknown[],
  chats: [] as unknown[],
  offline: false,
  post: (_path: string): Promise<unknown> => Promise.resolve({}),
}));
vi.mock("../api", () => ({
  ApiError: class extends Error {},
  api: {
    get: (path: string) => {
      if (db.offline) return Promise.reject(new Error("offline"));
      if (path.endsWith("/conversation")) return Promise.resolve({ items: db.items });
      if (path.startsWith("/chats/agents"))
        return Promise.resolve([{ type: "helper", name: "Helper", prompt_ready: true }]);
      return Promise.resolve(path === "/chats" ? db.chats : []);
    },
    post: (path: string) => db.post(path),
  },
}));
vi.mock("../auth", () => ({
  apiBase: () => "",
  authDisabled: () => Promise.resolve(false),
  sessionInfo: () => Promise.resolve(null),
  draftOwner: () => "u1/w1",
  confirmDraftOwner: () => Promise.resolve(),
}));
vi.mock("../events", async (original) => ({
  ...(await original<typeof EventsModule>()),
  events: { subscribe: () => () => undefined, onReconnect: () => () => undefined },
}));

import { readDraft, saveDraft } from "../drafts";
import type * as EventsModule from "../events";
import { TaskChatTab } from "./task-tab";

const flush = () => new Promise((r) => setTimeout(r, 0));

let tab: TaskChatTab | null = null;
afterEach(() => {
  tab?.destroy();
  tab = null;
  document.body.innerHTML = "";
  sessionStorage.clear();
  Object.assign(db, {
    items: [],
    chats: [],
    offline: false,
    post: () => Promise.resolve({}),
  });
});

const DRAFT = "task-chat.t1";

async function mount(draft = ""): Promise<HTMLElement> {
  if (draft) saveDraft(DRAFT, draft);
  const pane = document.createElement("div");
  document.body.append(pane);
  tab = new TaskChatTab(pane, {
    task: { id: "t1", title: "T" },
    stageLabel: (s: string) => s,
    refresh: () => Promise.resolve(),
  });
  await flush();
  return pane;
}
async function open(draft = ""): Promise<HTMLElement> {
  const pane = await mount(draft);
  pane.querySelector<HTMLElement>('[data-view="new"]')?.click();
  await flush();
  return pane;
}
const input = (pane: HTMLElement) => pane.querySelector("textarea") as HTMLTextAreaElement;

Element.prototype.scrollIntoView = () => undefined;

describe("a new chat in the task", () => {
  it("shares the task's draft, as its other chats do", async () => {
    const pane = await open("half a question");
    expect(input(pane).value).toBe("half a question");
    input(pane).value = "half a question?";
    input(pane).dispatchEvent(new Event("input"));
    expect(readDraft(DRAFT)).toBe("half a question?");
  });

  it("opens the agent list when nothing was typed", async () => {
    const pane = await open();
    expect(input(pane).value).toBe("@");
  });

  it("opens one composer for two quick clicks", async () => {
    const pane = await open("x");
    const again = pane.querySelector<HTMLElement>('[data-view="new"]');
    again?.click();
    pane.querySelector<HTMLElement>('[data-view="new"]')?.click();
    await flush();
    expect(pane.querySelectorAll("textarea")).toHaveLength(1);
  });
});

const run = (id: string, live = true): Run => ({
  kind: "run",
  run_id: id,
  at: "2026-12-01T00:00:00Z",
  agent: `agent-${id}`,
  live,
});

function type(pane: HTMLElement, text: string, cursor = text.length): HTMLTextAreaElement {
  const box = input(pane);
  box.focus();
  box.value = text;
  box.setSelectionRange(cursor, cursor);
  box.dispatchEvent(new Event("input"));
  return box;
}
function expectTyping(pane: HTMLElement, text: string, cursor: number): void {
  const box = input(pane);
  expect(box.value).toBe(text);
  expect(document.activeElement).toBe(box);
  expect([box.selectionStart, box.selectionEnd]).toEqual([cursor, cursor]);
  expect(pane.querySelectorAll("textarea")).toHaveLength(1);
}
const submit = (pane: HTMLElement) =>
  pane.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));

describe("what the person is typing when the run changes", () => {
  it("stays, with the cursor, when another agent takes over", async () => {
    db.items = [run("one")];
    const pane = await mount("old draft");
    type(pane, "a long reply", 6);
    db.items = [run("one", false), run("two")];
    await tab?.reload();
    expectTyping(pane, "a long reply", 6);
    expect(pane.querySelector("form")?.textContent).toContain("agent-two");
    expect(pane.querySelectorAll(".cx-feed")).toHaveLength(1);
    expect(pane.querySelector(".cx-tab-body")?.firstElementChild?.className).toBe("cx-feed");
  });

  it("stays when the first agent starts", async () => {
    const pane = await mount();
    expect(pane.querySelector<HTMLElement>("[data-cx=pick]")?.hidden ?? true).toBe(true);
    type(pane, "before you start", 3);
    db.items = [run("one")];
    await tab?.reload();
    expectTyping(pane, "before you start", 3);
    expect(pane.querySelector<HTMLElement>("[data-cx=pick]")?.hidden).toBe(false);
  });

  it("stays in a chat of the task and in a new one", async () => {
    db.items = [run("one")];
    db.chats = [{ id: "c1", task_id: "t1", agent_type: "helper", status: "idle" }];
    const pane = await mount();
    for (const view of ['[data-tab^="chat:"]', '[data-view="new"]']) {
      pane.querySelector<HTMLElement>(view)?.click();
      await flush();
      type(pane, `in ${view}`, 2);
      await tab?.reload();
      await flush();
      expectTyping(pane, `in ${view}`, 2);
    }
  });

  it("moves to the run when its chat was archived meanwhile", async () => {
    db.items = [run("one")];
    db.chats = [{ id: "c1", task_id: "t1", agent_type: "helper", status: "idle" }];
    const pane = await mount();
    pane.querySelector<HTMLElement>('[data-tab^="chat:"]')?.click();
    await flush();
    type(pane, "a long reply");
    db.chats = [];
    await tab?.reload();
    expect(pane.querySelectorAll("textarea")).toHaveLength(1);
    expect(pane.querySelectorAll(".cx-feed")).toHaveLength(1);
    expect(input(pane).value).toBe("a long reply");
  });

  it("stays when the new run cannot be read", async () => {
    db.items = [run("one")];
    const pane = await mount();
    type(pane, "a long reply", 6);
    db.offline = true;
    await tab?.reload();
    expectTyping(pane, "a long reply", 6);
  });
});

describe("a message sent to the run", () => {
  it("leaves the box and is not offered again in a new chat", async () => {
    db.items = [run("one")];
    const pane = await mount("fix X");
    submit(pane);
    await flush();
    expect(input(pane).value).toBe("");
    expect(readDraft(DRAFT)).toBe("");
    pane.querySelector<HTMLElement>('[data-view="new"]')?.click();
    await flush();
    expect(input(pane).value).toBe("@");
  });

  it("keeps the text added while it was on its way", async () => {
    db.items = [run("one")];
    let sent = (): void => undefined;
    db.post = () => new Promise((r) => (sent = () => r({})));
    const pane = await mount("fix X");
    submit(pane);
    type(pane, "fix X and Y");
    sent();
    await flush();
    expect(input(pane).value).toBe("and Y");
    expect(readDraft(DRAFT)).toBe("and Y");
  });

  it("is not offered again in the chat that answers it", async () => {
    const pane = await mount("fix X");
    db.chats = [{ id: "c1", task_id: "t1", agent_type: "helper", status: "idle" }];
    submit(pane);
    await flush();
    expect(pane.querySelector('[data-tab^="chat:"]')?.getAttribute("aria-selected")).toBe("true");
    expect(input(pane).value).toBe("");
  });

  it("does not take the focus back from where the person went", async () => {
    db.items = [run("one")];
    const other = document.createElement("input");
    document.body.append(other);
    const pane = await mount("fix X");
    input(pane).focus();
    submit(pane);
    other.focus();
    await flush();
    expect(document.activeElement).toBe(other);
  });
});

describe("leaving a conversation while its message is on its way", () => {
  const view = async (pane: HTMLElement, name: string) => {
    pane.querySelector<HTMLElement>(`[data-view="${name}"], [data-tab^="${name}"]`)?.click();
    await flush();
  };
  function held() {
    const answers: Array<{ path: string; ok: (v?: unknown) => void; refuse: () => void }> = [];
    db.post = (path) =>
      new Promise((ok, fail) =>
        answers.push({ path, ok: (v = {}) => ok(v), refuse: () => fail(new Error("refused")) }),
      );
    return answers;
  }
  async function inChat() {
    db.items = [run("one")];
    db.chats = [{ id: "c1", task_id: "t1", agent_type: "helper", status: "idle" }];
    const pane = await mount();
    await view(pane, "chat");
    const answers = held();
    type(pane, "hello");
    submit(pane);
    await flush();
    return { pane, answers };
  }

  it("does not show the sent text in the next box, nor wipe what is typed there", async () => {
    const { pane, answers } = await inChat();
    await view(pane, "new");
    expect(input(pane).value).toBe("@");
    type(pane, "another matter");
    answers[0].ok();
    await flush();
    expect(input(pane).value).toBe("another matter");
    expect(readDraft(DRAFT)).toBe("another matter");
    await view(pane, "chat");
    expect(input(pane).value).toBe("another matter");
  });

  it("does not show it in its own chat either, opened again before the answer", async () => {
    const { pane, answers } = await inChat();
    await view(pane, "current");
    await view(pane, "chat");
    expect(input(pane).value).toBe("");
    answers[0].ok();
    await flush();
    expect(input(pane).value).toBe("");
  });

  it("gives a refused message back to its own chat only", async () => {
    const { pane, answers } = await inChat();
    await view(pane, "current");
    answers[0].refuse();
    await flush();
    expect(input(pane).value).toBe("");
    expect(readDraft(DRAFT)).toBe("");
    await view(pane, "chat");
    expect(input(pane).value).toBe("hello");
    expect(readDraft(DRAFT)).toBe("hello");
  });

  it("puts a refused message before what is being typed in its chat, with the cursor", async () => {
    const { pane, answers } = await inChat();
    await view(pane, "current");
    await view(pane, "chat");
    type(pane, "and more", 3);
    answers[0].refuse();
    await flush();
    expectTyping(pane, "hello\n\nand more", 10);
    expect(readDraft(DRAFT)).toBe("hello\n\nand more");
  });

  it("keeps a refused message in the box when nobody left", async () => {
    const { pane, answers } = await inChat();
    expect(readDraft(DRAFT)).toBe("hello");
    answers[0].refuse();
    await flush();
    expect(input(pane).value).toBe("hello");
    expect(readDraft(DRAFT)).toBe("hello");
  });

  it("gives it back to the tab opened again meanwhile", async () => {
    const { pane, answers } = await inChat();
    tab?.destroy();
    pane.remove();
    const again = await mount();
    await view(again, "chat");
    answers[0].refuse();
    await flush();
    expect(input(again).value).toBe("hello");
  });

  it("does the same with a message to the run", async () => {
    db.items = [run("one")];
    const pane = await mount("fix X");
    const answers = held();
    submit(pane);
    await view(pane, "new");
    expect(input(pane).value).toBe("@");
    answers[0].refuse();
    await flush();
    expect(input(pane).value).toBe("@");
    await view(pane, "current");
    expect(input(pane).value).toBe("fix X");
  });

  it("follows the chat its first message creates", async () => {
    db.items = [run("one")];
    const pane = await mount();
    await view(pane, "new");
    const answers = held();
    type(pane, "first message");
    submit(pane);
    await flush();
    await view(pane, "current");
    answers[0].ok({ id: "c9", task_id: "t1", agent_type: "helper", status: "idle" });
    await flush();
    const pressed = pane.querySelector<HTMLElement>(
      "[role=tab][aria-selected=true], [data-view][aria-pressed=true]",
    );
    expect(pressed?.dataset.tab).toBe("current");
    answers[1].refuse();
    await flush();
    expect(input(pane).value).toBe("");
    await view(pane, "chat");
    expect(input(pane).value).toBe("first message");
  });
});

describe("a message the daemon refused", () => {
  const CHAT = { id: "c1", task_id: "t1", agent_type: "helper", status: "idle" };
  const message = (id: string, body: string) => ({
    kind: "message",
    message: { id, role: "user", body, created_at: "2026-12-01T00:00:01Z" },
  });
  const notice = (pane: HTMLElement) => pane.querySelector('[role="alert"]:not([hidden])');
  const refuse = () => Promise.reject(new Error("refused"));

  async function reloadPage(pane: HTMLElement): Promise<HTMLElement> {
    tab?.destroy();
    pane.remove();
    return mount();
  }
  async function refused(text = "fix X"): Promise<HTMLElement> {
    db.items = [message("m1", "hello"), run("one")];
    db.post = refuse;
    const pane = await mount(text);
    submit(pane);
    await flush();
    return pane;
  }

  it("is there with its error after the page is loaded again", async () => {
    const before = await refused();
    expect(input(before).value).toBe("fix X");
    expect(notice(before)).not.toBeNull();
    const pane = await reloadPage(before);
    expect(input(pane).value).toBe("fix X");
    expect(notice(pane)?.textContent).toContain("Your message was not sent");
  });

  it("goes out once when it is sent again, and the error leaves", async () => {
    const pane = await reloadPage(await refused());
    const post = vi.fn(() => Promise.resolve({}));
    db.post = post;
    submit(pane);
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(input(pane).value).toBe("");
    expect(notice(pane)).toBeNull();
    const again = await reloadPage(pane);
    expect(input(again).value).toBe("");
    expect(notice(again)).toBeNull();
  });

  it("can be edited, and then only the new words are kept", async () => {
    const pane = await reloadPage(await refused());
    type(pane, "fix Y");
    const again = await reloadPage(pane);
    expect(input(again).value).toBe("fix Y");
  });

  it("can be discarded", async () => {
    const pane = await reloadPage(await refused());
    pane.querySelector<HTMLElement>('[data-cx="discard"]')?.click();
    expect(input(pane).value).toBe("");
    expect(notice(pane)).toBeNull();
    const again = await reloadPage(pane);
    expect(input(again).value).toBe("");
    expect(notice(again)).toBeNull();
  });

  it("is not offered again when the daemon had it after all", async () => {
    const before = await refused();
    db.items = [message("m1", "hello"), run("one"), message("m2", "fix X")];
    const pane = await reloadPage(before);
    expect(input(pane).value).toBe("");
    expect(notice(pane)).toBeNull();
  });

  it("is not sent twice when the daemon had it and the page did not know", async () => {
    const pane = await refused();
    db.items = [message("m1", "hello"), run("one"), message("m2", "fix X")];
    const post = vi.fn(() => Promise.resolve({}));
    db.post = post;
    submit(pane);
    await flush();
    expect(post).not.toHaveBeenCalled();
    expect(input(pane).value).toBe("");
    expect(notice(pane)).toBeNull();
  });

  it("is not taken for an older message with the same words", async () => {
    const pane = await reloadPage(await refused("hello"));
    expect(input(pane).value).toBe("hello");
    expect(notice(pane)).not.toBeNull();
  });

  it("is not sent while the daemon cannot say whether it has it", async () => {
    const pane = await refused();
    const post = vi.fn(() => Promise.resolve({}));
    db.post = post;
    db.offline = true;
    submit(pane);
    await flush();
    expect(post).not.toHaveBeenCalled();
    expect(input(pane).value).toBe("fix X");
    expect(notice(pane)).not.toBeNull();
  });

  it("opens the chat it was for, also when the person had left it", async () => {
    db.items = [run("one")];
    db.chats = [CHAT];
    const before = await mount();
    before.querySelector<HTMLElement>('[data-tab^="chat:"]')?.click();
    await flush();
    let fail = (): void => undefined;
    db.post = () => new Promise((_, no) => (fail = () => no(new Error("refused"))));
    type(before, "hello");
    submit(before);
    before.querySelector<HTMLElement>('[data-tab="current"]')?.click();
    await flush();
    fail();
    await flush();
    const pane = await reloadPage(before);
    await flush();
    expect(pane.querySelector('[data-tab^="chat:"]')?.getAttribute("aria-selected")).toBe("true");
    expect(input(pane).value).toBe("hello");
    expect(notice(pane)).not.toBeNull();
  });

  it("stays out of storage when it may hold a secret", async () => {
    const pane = await refused("the password is example99x");
    expect(input(pane).value).toBe("the password is example99x");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("example99x");
  });
});
