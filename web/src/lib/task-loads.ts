import { keepFresh, type KeepFreshOpts } from "./freshness";
import { latest, pageSignal, type Turn } from "./page";

export async function answerOf<T>(turn: Turn, read: Promise<T>): Promise<T | null> {
  try {
    const value = await read;
    return turn.stale() ? null : value;
  } catch (err) {
    if (turn.stale()) return null;
    throw err;
  }
}

export async function freshAnswer<T>(turn: Turn, opts: KeepFreshOpts<T>): Promise<T | null> {
  const seen = { ...opts.freshness };
  try {
    return await answerOf(turn, keepFresh({ ...opts, freshness: seen }));
  } finally {
    if (!turn.stale()) Object.assign(opts.freshness, seen);
  }
}

export interface SideRead<T> {
  readonly error: string;
  read(id: string): Promise<T | null>;
  forget(): void;
}

export function sideRead<T>(
  fetch: (id: string, signal: AbortSignal) => Promise<T>,
  page: AbortSignal = pageSignal(),
): SideRead<T> {
  const next = latest(page);
  let error = "";
  return {
    get error() {
      return error;
    },
    async read(id) {
      const turn = next();
      try {
        const value = await answerOf(turn, fetch(id, turn.signal));
        if (!turn.stale()) error = "";
        return value;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        return null;
      }
    },
    forget() {
      next();
      error = "";
    },
  };
}

export interface LoadedTask<T> {
  task: T;
  parent: T | null;
}

export interface TaskLoads<T> {
  open(id: string): Promise<LoadedTask<T> | null>;
  refresh(id: string): Promise<LoadedTask<T> | null>;
  cancel(): void;
}

export function taskLoads<T extends { parent_id?: string | null }>(o: {
  task: (id: string, signal: AbortSignal) => Promise<T>;
  parent: (task: T, signal: AbortSignal) => Promise<T | null>;
  page?: AbortSignal;
}): TaskLoads<T> {
  const next = latest(o.page ?? pageSignal());
  let opening = false;

  async function read(id: string, signal: AbortSignal): Promise<LoadedTask<T>> {
    const task = await o.task(id, signal);
    return { task, parent: task.parent_id ? await o.parent(task, signal) : null };
  }

  return {
    async open(id) {
      const turn = next();
      opening = true;
      try {
        return await answerOf(turn, read(id, turn.signal));
      } finally {
        if (!turn.stale()) opening = false;
      }
    },
    async refresh(id) {
      if (opening) return null;
      const turn = next();
      return answerOf(turn, read(id, turn.signal));
    },
    cancel() {
      next();
      opening = false;
    },
  };
}
