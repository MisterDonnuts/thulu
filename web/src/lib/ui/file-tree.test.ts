// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  fileChangeHTML,
  fileLegendHTML,
  fileTreeHTML,
  setFileTreeCurrent,
  type FileChange,
} from "./file-tree";

function tree(html: string): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = html;
  return box;
}

describe("fileTreeHTML", () => {
  const box = tree(
    fileTreeHTML([
      { name: "src <a>", open: true, attrs: { "data-dir": "src" } },
      { name: "b.ts", depth: 1, change: "D", mark: "lock", done: true, added: "+1" },
    ]),
  );
  const [folder, file] = box.querySelectorAll<HTMLButtonElement>("button");

  it("draws a folder as a button that says whether it is open", () => {
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(folder.dataset.dir).toBe("src");
    expect(folder.textContent).toBe("src <a>");
  });

  it("draws a file with what happened to it, indented by its depth", () => {
    expect(file.hasAttribute("aria-expanded")).toBe(false);
    expect(file.querySelector(".file-change")?.textContent).toBe("D");
    expect(file.className).toBe("file-tree-row file-tree-gone file-tree-done");
    expect(file.style.getPropertyValue("--file-tree-depth")).toBe("1");
    expect(file.querySelector(".file-tree-mark")).not.toBeNull();
    expect(file.querySelector(".delta")?.textContent).toBe("+1");
  });

  it("refuses a row that is neither or both, a bad depth and an unknown change", () => {
    expect(() => fileTreeHTML([{ name: "x" }])).toThrow(/a folder or a file/);
    expect(() => fileTreeHTML([{ name: "x", open: true, change: "A" }])).toThrow(
      /a folder or a file/,
    );
    expect(() => fileTreeHTML([{ name: "x", change: "A", depth: -1 }])).toThrow(/bad depth/);
    expect(() => fileChangeHTML("R" as FileChange)).toThrow(/no change/);
  });
});

describe("setFileTreeCurrent", () => {
  it("moves the mark to the row that matches", () => {
    const box = tree(
      fileTreeHTML([
        { name: "a", change: "A", current: true, attrs: { "data-file": "a" } },
        { name: "b", change: "A", attrs: { "data-file": "b" } },
      ]),
    );
    setFileTreeCurrent(box, (row) => row.dataset.file === "b");
    const marked = [...box.querySelectorAll<HTMLElement>("[aria-current]")];
    expect(marked.map((row) => row.dataset.file)).toEqual(["b"]);
  });
});

describe("fileLegendHTML", () => {
  it("names each sign, escaped", () => {
    const box = tree(
      fileLegendHTML([
        { change: "A", label: "<new>" },
        { mark: "lock", label: "L" },
      ]),
    );
    expect(box.textContent).toBe("A<new>L");
    expect(box.querySelectorAll(".file-tree-mark")).toHaveLength(1);
  });
});
