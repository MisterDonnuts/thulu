import { dirty } from "./reactive";

export function focusNewPage(): void {
  const at = document.activeElement;
  const left = !at || at === document.body || !!at.closest("#sidebar, [role=banner]");
  if (!left || dirty.isFocusInEditable() || dirty.hasOpenModal()) return;
  const main = document.querySelector<HTMLElement>("main");
  const heading = main?.querySelector<HTMLElement>("h1:not([contenteditable])");
  for (const el of [heading, main]) {
    if (!el) continue;
    if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    if (document.activeElement === el) return;
  }
}
