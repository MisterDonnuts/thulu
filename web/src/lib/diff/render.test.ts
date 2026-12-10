// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { t } from "../../i18n";
import type { DiffFile } from "./model";
import { DiffPainter } from "./render";

// What a tab opened before a deploy sees: the chunk the old build named is gone.
vi.mock("@pierre/diffs", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

const file: DiffFile = {
  path: "src/app.ts",
  status: "M",
  added: 1,
  deleted: 1,
  blob: "b",
  binary: false,
  old_size: 0,
  new_size: 0,
  generated: false,
  locked: false,
  locked_changed: false,
  patch: "@@ -1 +1 @@\n-const a = 1;\n+const a = <2>;\n",
};

describe("DiffPainter without the library", () => {
  it("says Thulu was updated, offers a reload and keeps the patch as text", async () => {
    const reload = vi.fn();
    const holder = document.createElement("div");
    const painted = await new DiffPainter(reload).paint(holder, file, {
      style: "unified",
      theme: "light",
      phone: false,
    });

    expect(painted).toBe(false);
    const notice = holder.querySelector(".callout.df-libfail");
    expect(notice?.textContent).toContain(t("tasks.diff.notices.lib_failed"));
    const btn = notice?.querySelector<HTMLButtonElement>("button.btn.df-reload");
    expect(btn?.textContent).toBe(t("tasks.diff.notices.reload"));
    expect(holder.querySelector("pre.df-plain")?.textContent).toBe(file.patch);

    btn?.click();
    expect(reload).toHaveBeenCalledOnce();
  });
});
