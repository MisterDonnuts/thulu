export function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window.matchMedia === "function" &&
      // i18n-ignore a media query
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

export function revealIn(el: HTMLElement | null | undefined): void {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove("expand-in");
  void el.offsetWidth;
  el.classList.add("expand-in");
  el.addEventListener("animationend", () => el.classList.remove("expand-in"), { once: true });
}

export function setDisclosed(
  button: Element | null | undefined,
  body: HTMLElement | null | undefined,
  open: boolean,
  opts: { animate?: boolean } = {},
): void {
  if (button) button.setAttribute("aria-expanded", String(open));
  if (!body) return;
  const was = !body.hidden;
  body.hidden = !open;
  if (open && !was && opts.animate) revealIn(body);
}
