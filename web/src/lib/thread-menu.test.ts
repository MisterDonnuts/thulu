// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { threadMenuButtonHTML, threadMenuEntries, type ThreadActionsInput } from "./activity-html";
import { bindThreadMenu, type ThreadMenuHandle } from "./thread-menu";
import { menuHTML } from "./ui";

const base: ThreadActionsInput = {
  id: "c1",
  replies: 0,
  resolved: false,
  agent: "coder",
  canSubtask: true,
  offerReply: false,
};
const titles = (a: Partial<ThreadActionsInput>) =>
  threadMenuEntries({ ...base, ...a }).map((e) => ("title" in e ? e.title : ""));

describe("threadMenuEntries", () => {
  it("offers only what applies to the comment", () => {
    expect(titles({})).toEqual(["Make subtask"]);
    expect(titles({ replies: 2 })).toEqual(["Resolve thread", "Send to coder", "Make subtask"]);
    expect(titles({ replies: 2, offerSend: false })).toEqual(["Resolve thread", "Make subtask"]);
    expect(titles({ replies: 2, resolved: true, offerReply: true, canHide: true })).toEqual([
      "Reply",
      "Reopen",
      "Make subtask",
      "Hide",
    ]);
    expect(titles({ seeActivity: true })).toEqual(["Make subtask", "See in Activity"]);
  });

  it("says why the thread cannot be sent yet", () => {
    const send = threadMenuEntries({ ...base, replies: 1, agent: "", stageAgent: "writer" })[1];
    expect(send).toMatchObject({ title: "Send to writer", disabled: true });
    expect(send).toHaveProperty("sub", expect.stringContaining("has not run yet"));
    expect(threadMenuEntries({ ...base, replies: 1 })[1]).toHaveProperty("sub", undefined);
  });

  it("draws no button when nothing applies", () => {
    expect(threadMenuButtonHTML({ ...base, canSubtask: false }, "Ana")).toBe("");
    expect(threadMenuButtonHTML(base, "Ana")).toContain("Actions for the comment by Ana");
  });
});

function find(scope: ParentNode, sel: string): HTMLElement {
  const el = scope.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
}

describe("bindThreadMenu", () => {
  let root: HTMLElement;
  let menu: HTMLElement;
  let handle: ThreadMenuHandle;
  let inputs: Map<string, ThreadActionsInput>;
  const picked = vi.fn();
  const list = () => find(root, ".list");
  const button = (id: string) => find(root, `[data-thread-menu="${id}"]`);
  const draw = () => {
    list().innerHTML = [...inputs.values()].map((a) => threadMenuButtonHTML(a, a.id)).join("");
  };
  const press = (el: HTMLElement, key: string) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

  beforeEach(() => {
    picked.mockReset();
    document.body.innerHTML = `<section><div class="list"></div>${menuHTML([], { id: "m", floating: true, label: "x" })}</section>`;
    root = find(document, "section");
    menu = find(document, "#m");
    inputs = new Map([
      ["c1", { ...base, replies: 2 }],
      ["c2", { ...base, id: "c2" }],
    ]);
    draw();
    root.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      const sub = el.closest<HTMLElement>("[data-thread-subtask]");
      const resolve = el.closest<HTMLElement>("[data-thread-resolve]");
      const apply = el.closest<HTMLElement>("[data-thread-apply]");
      if (sub) picked("subtask", sub.dataset.threadSubtask);
      if (resolve) picked("resolve", resolve.dataset.threadResolve);
      if (apply) picked("apply", apply.dataset.threadApply);
    });
    handle = bindThreadMenu(root, menu, (id) => {
      const a = inputs.get(id);
      return a ? threadMenuEntries(a) : [];
    });
  });

  it("opens on the button with that comment's actions, and closes on a second click", () => {
    button("c2").click();
    expect(menu.hidden).toBe(false);
    expect(menu.textContent).toBe("Make subtask");
    expect(menu.getAttribute("aria-label")).toBe("Actions for the comment by c2");
    expect(button("c2").getAttribute("aria-expanded")).toBe("true");
    button("c2").click();
    expect(menu.hidden).toBe(true);
    expect(button("c2").getAttribute("aria-expanded")).toBe("false");
  });

  it("runs the picked action once and gives the focus back", () => {
    button("c2").click();
    find(menu, "[data-thread-subtask]").click();
    expect(picked.mock.calls).toEqual([["subtask", "c2"]]);
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(button("c2"));
  });

  it("does nothing on a disabled action", () => {
    inputs.set("c1", { ...base, replies: 1, agent: "" });
    button("c1").click();
    find(menu, "[data-thread-apply]").click();
    expect(picked).not.toHaveBeenCalled();
    expect(menu.hidden).toBe(false);
  });

  it("works from the keyboard", () => {
    button("c1").focus();
    press(button("c1"), "ArrowDown");
    expect(document.activeElement?.textContent).toContain("Resolve thread");
    press(document.activeElement as HTMLElement, "x");
    expect(picked.mock.calls).toEqual([["resolve", "c1"]]);
    press(button("c1"), "ArrowDown");
    press(document.activeElement as HTMLElement, "Escape");
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(button("c1"));
  });

  it("stays open over a redraw, on the same item, with the new actions", () => {
    button("c1").click();
    press(document.activeElement as HTMLElement, "ArrowDown");
    inputs.set("c1", { ...base, replies: 3, agent: "tester" });
    draw();
    handle.sync();
    expect(menu.hidden).toBe(false);
    expect(document.activeElement?.textContent).toContain("Send to tester");
    expect(button("c1").getAttribute("aria-expanded")).toBe("true");
  });

  it("closes when its comment is gone", () => {
    button("c2").click();
    inputs.delete("c2");
    draw();
    handle.sync();
    expect(menu.hidden).toBe(true);
    expect(menu.innerHTML).toBe("");
  });
});
