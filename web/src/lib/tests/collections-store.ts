// The project's collections, loaded once per page show and shared by every tab that shows or
// changes membership (library bar, case page, Colecciones, Por revisar).

import type { Collection, setMembership as SetMembership } from "../tests-api";

export type MembershipBody = Parameters<typeof SetMembership>[0];
export type MembershipResult = Awaited<ReturnType<typeof SetMembership>>;

export interface CollectionsStore {
  list(): Promise<Collection[]>; // listCollections(projectId, tz); cached per page show
  invalidate(): void; // after any save, membership change or run
  onChange(fn: () => void, signal: AbortSignal): void;
  // POST /evidence/collections/membership, then invalidate. Undo posts the result's `undo` here.
  setMembership(body: MembershipBody): Promise<MembershipResult>;
}

export interface CollectionsSource {
  load(): Promise<Collection[]>;
  setMembership(body: MembershipBody): Promise<MembershipResult>;
}

export function createCollectionsStore(src: CollectionsSource): CollectionsStore {
  let cached: Promise<Collection[]> | null = null;
  const listeners = new Set<() => void>();
  const store: CollectionsStore = {
    list() {
      if (!cached) {
        const p = src.load();
        cached = p;
        // A failed load is not kept: the next list() asks again.
        p.catch(() => {
          if (cached === p) cached = null;
        });
      }
      return cached;
    },
    invalidate() {
      cached = null;
      for (const fn of [...listeners]) fn();
    },
    onChange(fn, signal) {
      if (signal.aborted) return;
      listeners.add(fn);
      signal.addEventListener("abort", () => listeners.delete(fn), { once: true });
    },
    async setMembership(body) {
      const res = await src.setMembership(body);
      store.invalidate();
      return res;
    },
  };
  return store;
}
