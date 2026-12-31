import { dismissLayer, floatAt, menuFocusables, menuItemsHTML, menuKeyOf, menuStep } from "./ui";
import type { MenuEntry } from "./ui";

const TRIGGER = "data-thread-menu";

export interface ThreadMenuHandle {
  open(id: string, focus?: "first" | "last"): void;
  close(restoreFocus?: boolean): void;
  sync(): void;
}

export function bindThreadMenu(
  root: HTMLElement,
  menu: HTMLElement,
  entries: (id: string) => MenuEntry[],
): ThreadMenuHandle {
  let openID = "";
  let release: (() => void) | null = null;
  let follow: AbortController | null = null;

  const triggerOf = (id: string) =>
    root.querySelector<HTMLElement>(`[${TRIGGER}="${CSS.escape(id)}"]`);
  const place = () => {
    const at = openID ? triggerOf(openID) : null;
    if (at) floatAt(menu, at.getBoundingClientRect());
  };
  const attach = (trigger: HTMLElement) => {
    trigger.setAttribute("aria-expanded", "true");
    menu.setAttribute("aria-label", trigger.getAttribute("aria-label") ?? "");
    release?.();
    release = dismissLayer(menu, trigger, (restore) => close(restore));
  };

  function open(id: string, focus: "first" | "last" = "first") {
    close(false);
    const trigger = triggerOf(id);
    const items = entries(id);
    if (!trigger || items.length === 0) return;
    openID = id;
    menu.innerHTML = menuItemsHTML(items);
    menu.hidden = false;
    attach(trigger);
    place();
    follow = new AbortController();
    window.addEventListener("resize", place, { signal: follow.signal });
    window.addEventListener("scroll", place, {
      signal: follow.signal,
      capture: true,
      passive: true,
    });
    menuFocusables(menu)
      .at(focus === "last" ? -1 : 0)
      ?.focus();
  }

  function close(restoreFocus = true) {
    if (!openID) return;
    const trigger = triggerOf(openID);
    const hadFocus = menu.contains(document.activeElement);
    openID = "";
    release?.();
    release = null;
    follow?.abort();
    follow = null;
    menu.hidden = true;
    menu.innerHTML = "";
    trigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus && hadFocus) trigger?.focus();
  }

  function sync() {
    if (!openID) return;
    const trigger = triggerOf(openID);
    const items = entries(openID);
    if (!trigger || items.length === 0) {
      close(false);
      return;
    }
    const at = menuFocusables(menu).indexOf(document.activeElement as HTMLElement);
    menu.innerHTML = menuItemsHTML(items);
    attach(trigger);
    place();
    const now = menuFocusables(menu);
    if (at >= 0) now.at(Math.min(at, now.length - 1))?.focus();
  }

  root.addEventListener("click", (e) => {
    const trigger = (e.target as HTMLElement).closest<HTMLElement>(`[${TRIGGER}]`);
    if (!trigger) return;
    const id = trigger.getAttribute(TRIGGER) ?? "";
    if (openID === id) close();
    else open(id);
  });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const trigger = (e.target as HTMLElement).closest<HTMLElement>(`[${TRIGGER}]`);
    if (!trigger) return;
    e.preventDefault();
    e.stopPropagation();
    open(trigger.getAttribute(TRIGGER) ?? "", e.key === "ArrowUp" ? "last" : "first");
  });
  menu.addEventListener("click", (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>('[role="menuitem"]');
    if (!item) return;
    if (item.getAttribute("aria-disabled") === "true") {
      e.stopPropagation();
      return;
    }
    close();
  });
  menu.addEventListener("keydown", (e) => {
    if (menuStep(e, menu)) return;
    if (e.key === "Tab") {
      close(true);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = menuKeyOf(e);
    const hit = key ? menuFocusables(menu).find((el) => el.dataset.key === key) : undefined;
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    hit.click();
  });
  return { open, close, sync };
}
