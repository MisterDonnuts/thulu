// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  fileCardHTML,
  fileCardSkeletonHTML,
  fileCardStripHTML,
  type FileCardNoteTone,
} from "./file-card";

function card(html: string): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = html;
  return box.firstElementChild as HTMLElement;
}

const toggle = { label: "Fold", attrs: { "data-toggle": "" } };

describe("fileCardHTML", () => {
  it("splits the path so the file name reads apart from its folder", () => {
    const el = card(fileCardHTML({ path: "a/<b>/c.ts", toggle }));
    expect(el.querySelector(".file-card-dir")?.textContent).toBe("a/<b>/");
    expect(el.querySelector(".file-card-base")?.textContent).toBe("c.ts");
    expect(el.querySelector(".file-card-path")?.getAttribute("title")).toBe("a/<b>/c.ts");
  });

  it("hides the body and says so on the toggle while it is folded", () => {
    const shut = card(fileCardHTML({ path: "a", toggle, bodyHTML: "x" }));
    expect(shut.querySelector(".file-card-body")?.hasAttribute("hidden")).toBe(true);
    expect(shut.querySelector("[data-toggle]")?.getAttribute("aria-expanded")).toBe("false");
    const open = card(fileCardHTML({ path: "a", toggle, open: true, bodyHTML: "x" }));
    expect(open.querySelector(".file-card-body")?.hasAttribute("hidden")).toBe(false);
    expect(open.querySelector("[data-toggle]")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("says why under the head, with what to do about it", () => {
    const el = card(
      fileCardHTML({
        path: "a",
        toggle,
        note: "Locked <x>",
        noteTone: "warn",
        noteActionHTML: "<button>Show</button>",
      }),
    );
    const note = el.querySelector<HTMLElement>(".file-card-note");
    expect(note?.dataset.tone).toBe("warn");
    expect(note?.textContent).toBe("Locked <x>Show");
  });

  it("refuses a tone it does not draw", () => {
    expect(() =>
      fileCardHTML({ path: "a", toggle, note: "n", noteTone: "danger" as FileCardNoteTone }),
    ).toThrow(/no tone/);
  });
});

describe("fileCardStripHTML and fileCardSkeletonHTML", () => {
  it("escapes the text and keeps the action", () => {
    const el = card(fileCardStripHTML({ text: "<big>", actionHTML: "<button>All</button>" }));
    expect(el.textContent).toBe("<big>All");
  });

  it("hides the loading card from screen readers", () => {
    expect(card(fileCardSkeletonHTML()).getAttribute("aria-hidden")).toBe("true");
  });
});
