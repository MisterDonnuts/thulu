// "Visto" per person, in this browser: localStorage octopus.diff.seen.<task> holds { path: blob }.
// A file counts as seen only while its blob is the one marked, so a new version of it comes back
// unseen.

type Store = Pick<Storage, "getItem" | "setItem">;

const PREFIX = "octopus.diff.seen.";

export function seenKey(taskId: string): string {
  return PREFIX + taskId;
}

function defaultStore(): Store | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export class SeenFiles {
  private map = new Map<string, string>();

  constructor(
    private readonly taskId: string,
    private readonly store: Store | null = defaultStore(),
  ) {
    try {
      const raw = store?.getItem(seenKey(taskId));
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>))
          if (typeof v === "string") this.map.set(k, v);
      }
    } catch {
      // deliberate: unreadable storage starts with nothing seen
    }
  }

  get task(): string {
    return this.taskId;
  }

  isSeen(f: { path: string; blob: string }): boolean {
    return this.map.get(f.path) === f.blob;
  }

  set(f: { path: string; blob: string }, seen: boolean): void {
    if (seen) this.map.set(f.path, f.blob);
    else this.map.delete(f.path);
    try {
      this.store?.setItem(seenKey(this.taskId), JSON.stringify(Object.fromEntries(this.map)));
    } catch {
      // deliberate: the mark holds for this visit even when the browser refuses to keep it
    }
  }

  count(files: Array<{ path: string; blob: string }>): number {
    return files.filter((f) => this.isSeen(f)).length;
  }
}
