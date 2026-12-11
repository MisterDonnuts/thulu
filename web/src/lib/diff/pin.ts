export interface Pin {
  stop(): void;
}

export interface FollowOptions {
  scroller: HTMLElement;
  watched: HTMLElement;
  target: () => HTMLElement | null;
  onStop?: () => void;
  idleMs?: number;
  maxMs?: number;
  now?: () => number;
}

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

export function leadIn(gap: number, view: number): number {
  if (Math.abs(gap) <= view) return 0;
  return gap - Math.sign(gap) * view;
}
