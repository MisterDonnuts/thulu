import { t } from "../i18n";
import { buttonHTML, type ButtonOptions } from "./ui/button";
import { calloutEl } from "./ui/callout";
import { emptyRowHTML, emptyStateHTML } from "./ui/empty";

export function loadErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const retryButton = (): ButtonOptions => ({
  label: t("common.buttons.retry"),
  size: "sm",
  icon: "refresh",
  attrs: { "data-load-retry": true },
});

export function loadErrorHTML(title: string, err: unknown, actionsHTML = "", cls = ""): string {
  return emptyStateHTML({
    size: "sm",
    tone: "danger",
    title,
    body: loadErrorText(err),
    actionHTML: buttonHTML(retryButton()) + actionsHTML,
    cls,
  });
}

export interface LoadState {
  ok: () => void;
  failed: (err: unknown) => void;
}

export function loadState(
  list: HTMLElement,
  o: { title: string | (() => string); retry: () => void; cols?: number; cls?: string },
): LoadState {
  let note: HTMLElement | null = null;
  const wire = (root: HTMLElement) =>
    root
      .querySelector<HTMLButtonElement>("[data-load-retry]")
      ?.addEventListener("click", () => o.retry());
  const title = () => (typeof o.title === "string" ? o.title : o.title());
  const clear = () => {
    note?.remove();
    note = null;
  };
  let inside = "";
  return {
    ok: clear,
    failed(err) {
      if (list.querySelector(":scope > :not(.row-empty, .empty-state)")) {
        if (note?.isConnected && note.dataset.said === loadErrorText(err)) return;
        clear();
        note = calloutEl({
          tone: "danger",
          icon: "alert",
          title: title(),
          body: loadErrorText(err),
          actionsHTML: buttonHTML(retryButton()),
          attrs: { role: "alert", "data-said": loadErrorText(err) },
        });
        (list.closest(".table-wrap") ?? list).before(note);
        wire(note);
        return;
      }
      clear();
      if (inside === loadErrorText(err) && list.querySelector("[data-load-retry]")) return;
      inside = loadErrorText(err);
      const html = loadErrorHTML(title(), err, "", o.cls);
      list.innerHTML =
        list.tagName === "TBODY" ? emptyRowHTML(undefined, { cols: o.cols, html }) : html;
      wire(list);
    },
  };
}
