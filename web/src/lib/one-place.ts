import { loadErrorHTML } from "./load-state";
import { latest, pageSignal, type Turn } from "./page";
import { buttonHTML } from "./ui/button";
import { emptyRowHTML } from "./ui/empty";

export interface View<T> {
  load: (signal: AbortSignal) => Promise<T>;
  loading?: () => void;
  show: (data: T, turn: Turn) => void | Promise<void>;
  failed: (error: Error, retry: () => void) => void;
}

export interface Place {
  open: <T>(view: View<T>) => Promise<boolean>;
  turn: () => Turn;
  clear: () => void;
}

export function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export function onePlace(page: AbortSignal = pageSignal()): Place {
  const next = latest(page);
  let now = next();
  async function open<T>(view: View<T>): Promise<boolean> {
    const turn = next();
    now = turn;
    view.loading?.();
    let data: T;
    try {
      data = await view.load(turn.signal);
    } catch (e) {
      if (!turn.stale()) view.failed(asError(e), () => void open(view));
      return false;
    }
    if (turn.stale()) return false;
    await view.show(data, turn);
    return !turn.stale();
  }
  return {
    open,
    turn: () => now,
    clear: () => {
      now = next();
    },
  };
}

export function paintLoading(host: HTMLElement): void {
  host.innerHTML = emptyRowHTML(undefined, { as: "div", loading: true });
}

export interface LoadFailure {
  title: string;
  error: Error;
  retry: () => void;
  back?: { label: string; run: () => void };
}

export function paintLoadFailure(host: HTMLElement, o: LoadFailure): void {
  host.innerHTML = loadErrorHTML(
    o.title,
    o.error,
    o.back
      ? buttonHTML({
          label: o.back.label,
          size: "sm",
          variant: "ghost",
          attrs: { "data-load-back": true },
        })
      : "",
  );
  host.querySelector("[data-load-retry]")?.addEventListener("click", o.retry);
  if (o.back) host.querySelector("[data-load-back]")?.addEventListener("click", o.back.run);
}
