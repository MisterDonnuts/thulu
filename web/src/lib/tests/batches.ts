import { getBatch, type Batch } from "../tests-api";

export const BATCH_POLL_MS = 5000;

export const isLive = (b: Pick<Batch, "status">): boolean =>
  b.status === "queued" || b.status === "running";

export function watchBatch(id: string, signal: AbortSignal, onUpdate: (b: Batch) => void): void {
  let timer = 0;
  const gone = (): boolean => signal.aborted;
  const tick = async () => {
    if (gone()) return;
    try {
      const b = await getBatch(id);
      if (gone()) return;
      onUpdate(b);
      if (!isLive(b)) return;
    } catch {
      if (gone()) return;
    }
    if (!gone()) timer = window.setTimeout(() => void tick(), BATCH_POLL_MS);
  };
  signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  timer = window.setTimeout(() => void tick(), BATCH_POLL_MS);
}
