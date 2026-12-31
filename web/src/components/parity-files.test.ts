import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { deltaHTML } from "../lib/ui/delta";
import { fileCardHTML, fileCardStripHTML } from "../lib/ui/file-card";
import {
  fileChangeHTML,
  fileLegendHTML,
  fileTreeHTML,
  type FileTreeRow,
} from "../lib/ui/file-tree";
import { paneBarHTML } from "../lib/ui/pane-bar";
import Delta from "./Delta.astro";
import FileCard from "./FileCard.astro";
import FileCardStrip from "./FileCardStrip.astro";
import FileChange from "./FileChange.astro";
import FileLegend from "./FileLegend.astro";
import FileTree from "./FileTree.astro";
import PaneBar from "./PaneBar.astro";
import { normalize } from "./parity-normalize";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

type Component = Parameters<AstroContainer["renderToString"]>[0];

async function same(
  component: Component,
  props: Record<string, unknown>,
  slots: Record<string, string>,
  html: string,
): Promise<void> {
  const astro = await container.renderToString(component, { props, slots });
  expect(normalize(astro)).toBe(normalize(html));
}

describe("the pieces of a change, in Astro and in TypeScript", () => {
  it("Delta", async () => {
    const o = { added: "+1", deleted: "−2", size: "xs", boxes: ["added", "none"] } as const;
    await same(
      Delta,
      { ...o, class: "x", "data-n": "1" },
      {},
      deltaHTML({ ...o, cls: "x", attrs: { "data-n": "1" } }),
    );
    await same(Delta, { added: "+1" }, {}, deltaHTML({ added: "+1" }));
  });

  it("FileTree and FileLegend", async () => {
    const rows: FileTreeRow[] = [
      { name: "src", open: true, attrs: { "data-dir": "src" } },
      {
        name: "a.ts",
        depth: 1,
        change: "M",
        mark: "lock",
        current: true,
        added: "+1",
        deleted: "−2",
      },
      { name: "b.ts", depth: 1, change: "D", done: true, title: "src/b.ts" },
    ];
    await same(
      FileTree,
      { rows, pop: true, class: "x" },
      {},
      fileTreeHTML(rows, { pop: true, cls: "x" }),
    );
    await same(FileChange, { change: "A" }, {}, fileChangeHTML("A"));
    const items = [
      { change: "A", label: "Added" },
      { mark: "lock", label: "Locked" },
    ] as const;
    await same(FileLegend, { items }, {}, fileLegendHTML(items));
  });

  it("FileCard and FileCardStrip", async () => {
    const toggle = { label: "Fold", attrs: { "data-toggle": "" } };
    const shut = { path: "a.ts", toggle };
    await same(FileCard, shut, {}, fileCardHTML(shut));
    const full = {
      path: "src/a.ts",
      toggle,
      open: true,
      done: true,
      note: "Why",
      noteTone: "warn",
    } as const;
    await same(
      FileCard,
      { ...full, class: "x", "data-path": "src/a.ts" },
      { tags: "<b></b>", aside: "<i></i>", "note-action": "<u></u>", default: "<p>code</p>" },
      fileCardHTML({
        ...full,
        cls: "x",
        attrs: { "data-path": "src/a.ts" },
        tagsHTML: "<b></b>",
        asideHTML: "<i></i>",
        noteActionHTML: "<u></u>",
        bodyHTML: "<p>code</p>",
      }),
    );
    const strip = { text: "Cut", tone: "warn", icon: "warn" } as const;
    await same(
      FileCardStrip,
      strip,
      { default: "<b></b>" },
      fileCardStripHTML({ ...strip, actionHTML: "<b></b>" }),
    );
  });

  it("PaneBar", async () => {
    const o = { edge: "bottom", label: "Waiting", title: "Push", text: "Ready" } as const;
    await same(
      PaneBar,
      { ...o, class: "x" },
      { lead: "<i></i>", default: "<b></b>", end: "<u></u>" },
      paneBarHTML({ ...o, cls: "x", leadHTML: "<i></i>", html: "<b></b>", endHTML: "<u></u>" }),
    );
    await same(PaneBar, { title: "11 files" }, {}, paneBarHTML({ title: "11 files" }));
  });
});
