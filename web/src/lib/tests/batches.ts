// Polls a batch every 5 s while it is queued or running; stops when it finishes or the signal
// aborts. A failed poll waits for the next tick.

import { getBatch, type Batch } from "../tests-api";

export const BATCH_POLL_MS = 5000;

export const isLive = (b: Pick<Batch, "status">): boolean =>
  b.status === "queued" || b.status === "running";

export function watchBatch(id: string, signal: AbortSignal, onUpdate: (b: Batch) => void): void {
  let timer = 0;
  // A call, not the property: TypeScript would keep the narrowing across the await.
  const gone = (): boolean => signal.aborted;
  const tick = async () => {
    if (gone()) return;
    try {
      const b = await getBatch(id);
      if (gone()) return;
      onUpdate(b);
      if (!isLive(b)) return;
    } catch {
      // keep polling: the next tick may reach the daemon
    }
    if (!gone()) timer = window.setTimeout(() => void tick(), BATCH_POLL_MS);
  };
  signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  timer = window.setTimeout(() => void tick(), BATCH_POLL_MS);
}
