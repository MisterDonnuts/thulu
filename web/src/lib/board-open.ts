import type { Turn } from "./page";

export interface BoardOpening {
  next: () => Turn;
  reset: () => void;
  start: () => Promise<void>;
  flow: () => Promise<boolean>;
  failed: (err: unknown) => void;
  cards: () => Promise<void>;
  mount: () => Promise<void>;
  arrive: () => void;
}

export function boardOpener(o: BoardOpening): () => Promise<void> {
  let started: Promise<void> | null = null;
  let mounted: Promise<void> | null = null;
  let arrived = false;
  return async () => {
    const turn = o.next();
    o.reset();
    try {
      started ??= o.start().catch((err: unknown) => {
        started = null;
        throw err;
      });
      await started;
      if (turn.stale() || !(await o.flow())) return;
    } catch (err) {
      if (!turn.stale()) o.failed(err);
      return;
    }
    await (mounted ??= o.mount());
    if (turn.stale()) return;
    await o.cards();
    if (turn.stale() || arrived) return;
    arrived = true;
    o.arrive();
  };
}
