import { isReadingChat } from "./reading";

export const UNREAD_KEY = "octopus.chat.unread";

export interface UnreadStorage {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export class ChatUnread {
  private readonly counts = new Map<string, number>();
  private readonly storage: UnreadStorage;

  constructor(storage: UnreadStorage) {
    this.storage = storage;
    try {
      const saved = JSON.parse(storage.get(UNREAD_KEY) ?? "{}") as Record<string, number>;
      for (const [k, v] of Object.entries(saved)) if (v > 0) this.counts.set(k, v);
    } catch {
      // A broken entry starts the counts over.
    }
  }

  added(chatId: string, role: string, activeChatId: string | null): boolean {
    if (!chatId || role === "user" || chatId === activeChatId || isReadingChat(chatId))
      return false;
    this.counts.set(chatId, (this.counts.get(chatId) ?? 0) + 1);
    this.save();
    return true;
  }

  clear(chatId: string): boolean {
    if (!this.counts.delete(chatId)) return false;
    this.save();
    return true;
  }

  keepOnly(chatIds: Iterable<string>): boolean {
    const keep = new Set(chatIds);
    let changed = false;
    for (const id of [...this.counts.keys()]) {
      if (keep.has(id)) continue;
      this.counts.delete(id);
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }

  has(chatId: string): boolean {
    return (this.counts.get(chatId) ?? 0) > 0;
  }

  total(): number {
    let n = 0;
    for (const v of this.counts.values()) n += v;
    return n;
  }

  private save(): void {
    this.storage.set(UNREAD_KEY, JSON.stringify(Object.fromEntries(this.counts)));
  }
}
