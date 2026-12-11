// Under the daemon's CSP (internal/middleware/security.go: script-src 'self', no wasm-unsafe-eval,
// style-src-elem 'self'): shiki's JS regex engine instead of WASM, no blob: worker pool, and theme
// CSS through host-theme.ts, which astro.config.mjs swaps in. astro dev may pre-bundle the library
// without the swap; it sends no CSP.

import type * as Diffs from "@pierre/diffs";

import { locale, t } from "../../i18n";
import { buttonHTML, calloutHTML, esc } from "../ui";
import type { DiffFile, DiffStyle } from "./model";
import { hasLanguage } from "./shiki-langs";

type DiffsModule = typeof Diffs;
type FileDiffInstance = Diffs.FileDiff<undefined, undefined>;

let loading: Promise<DiffsModule> | null = null;

export function loadDiffs(): Promise<DiffsModule> {
  loading ??= import("@pierre/diffs").then((m) => {
    m.registerCustomCSSVariableTheme("thulu", {}, false);
    m.i18n.set({
      locale,
      messages: {
        noNewlineAtEndOfFile: t("tasks.diff.lib.no_newline"),
        expandAll: t("tasks.diff.lib.expand_all"),
        expandLine: t("tasks.diff.lib.expand_line"),
      },
    });
    return m;
  });
  loading.catch(() => {
    // A failed chunk load can succeed later (a deploy replaced the chunks): try again next time.
    loading = null;
  });
  return loading;
}

export function libFailedHTML(): string {
  return calloutHTML({
    tone: "warn",
    icon: "warn",
    body: t("tasks.diff.notices.lib_failed"),
    cls: "df-libfail",
    actionsHTML: buttonHTML({
      label: t("tasks.diff.notices.reload"),
      size: "sm",
      cls: "df-reload",
    }),
  });
}

export interface PaintView {
  style: DiffStyle;
  theme: "light" | "dark";
  phone: boolean;
}

export class DiffPainter {
  private instances = new Map<string, FileDiffInstance>();

  constructor(private reload: () => void = () => location.reload()) {}

  async paint(holder: HTMLElement, file: DiffFile, view: PaintView): Promise<boolean> {
    const patch = file.patch ?? "";
    let lib: DiffsModule;
    try {
      lib = await loadDiffs();
    } catch {
      this.plain(holder, patch);
      return false;
    }
    const parsed = lib.parsePatchFiles(patch).at(0)?.files.at(0);
    if (!parsed) {
      this.plain(holder, patch, false);
      return true;
    }
    const lang = parsed.lang ?? lib.getFiletypeFromFileName(parsed.name);
    const fileDiff = lib.setLanguageOverride(parsed, lang && hasLanguage(lang) ? lang : "text");
    this.release(file.path);
    holder.replaceChildren();
    const inst = new lib.FileDiff({
      theme: "thulu",
      themeType: view.theme,
      diffStyle: view.phone ? "unified" : view.style,
      disableFileHeader: true,
      overflow: view.phone || view.style === "split" ? "scroll" : "wrap",
      lineDiffType: "word-alt",
      // "line-info" writes "N unmodified lines" in fixed English (DiffHunksRenderer.js).
      hunkSeparators: "metadata",
      diffIndicators: "bars",
      preferredHighlighter: "shiki-js",
    });
    inst.render({ fileDiff, containerWrapper: holder });
    this.instances.set(file.path, inst);
    return true;
  }

  private plain(holder: HTMLElement, patch: string, warn = true): void {
    holder.innerHTML = (warn ? libFailedHTML() : "") + `<pre class="df-plain">${esc(patch)}</pre>`;
    holder.querySelector(".df-reload")?.addEventListener("click", () => this.reload());
  }

  release(path: string): void {
    this.instances.get(path)?.cleanUp();
    this.instances.delete(path);
  }

  cleanUp(): void {
    for (const path of [...this.instances.keys()]) this.release(path);
  }
}
