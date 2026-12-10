// Keeps a jump on its target while the content above it changes height. The Cambios tab paints
// file cards lazily as they near the viewport, and a painted card can be thousands of pixels
// taller than its placeholder: a scroll aimed at a card further down lands on whatever grew above
// it. Each time the watched element resizes, the target is scrolled into place again, until the
// layout has been still for idleMs, the person scrolls on their own, or maxMs runs out.
//
// Re-aims are instant. A smooth one restarts its animation on every resize, and the cards it
// glides past paint and grow on the way: a jump to the 30th of 38 files took about 4 s to settle.

export interface Pin {
  stop(): void;
}

export interface FollowOptions {
  scroller: HTMLElement;
  // Resizes whenever a card in it paints (the cards' column).
  watched: HTMLElement;
  // The target's current element (cards are replaced when they repaint); null ends the pin.
  target: () => HTMLElement | null;
  // Called once when the pin ends, on its own or through stop(); never from followTarget itself.
  onStop?: () => void;
  idleMs?: number;
  maxMs?: number;
  now?: () => number;
}

// What the person does to take over the scroll.
const TAKEOVER = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

export function followTarget(o: FollowOptions): Pin {
  if (typeof ResizeObserver === "undefined") return { stop: () => undefined };
  const idleMs = o.idleMs ?? 1500;
  const maxMs = o.maxMs ?? 6000;
  const now = o.now ?? Date.now;
  const started = now();
  const ac = new AbortController();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    ac.abort();
    ro.disconnect();
    clearTimeout(idle);
    o.onStop?.();
  };
  const wait = () => {
    clearTimeout(idle);
    idle = setTimeout(stop, idleMs);
  };
  for (const type of TAKEOVER)
    o.scroller.addEventListener(type, stop, { signal: ac.signal, passive: true });
  const ro = new ResizeObserver(() => {
    if (done) return;
    const el = o.target();
    if (!el || now() - started > maxMs) return stop();
    el.scrollIntoView({ block: "start", behavior: "auto" });
    wait();
  });
  ro.observe(o.watched);
  wait();
  return { stop };
}

// How far to scroll instantly before a smooth jump, so that only the last screen glides. gap is the
// target's distance from the scroller's top edge and view the scroller's height; the answer leaves
// the target one screen away, in the direction it was. A glide across the whole list would paint
// every card it passes, and each one that grows pushes the target further.
export function leadIn(gap: number, view: number): number {
  if (Math.abs(gap) <= view) return 0;
  return gap - Math.sign(gap) * view;
}
