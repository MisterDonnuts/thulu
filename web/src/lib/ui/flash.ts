export const FLASH_MS = 1600;

const timers = new WeakMap<Element, number>();

export function flashEl(el: Element): void {
  window.clearTimeout(timers.get(el));
  el.classList.add("flash");
  timers.set(
    el,
    window.setTimeout(() => el.classList.remove("flash"), FLASH_MS),
  );
}
