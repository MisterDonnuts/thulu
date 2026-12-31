import { textPrint } from "./draft-owner";
import { dropDraft, readDraft, saveDraft } from "./drafts";
import { StaleText, type TextConflict } from "./edit-conflict";

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

export interface TextSaver {
  start(saved: string, shown?: string, version?: string): void;
  edit(text: string): void;
  isDirty(): boolean;
  outdated(): boolean;
  replace(): Promise<boolean>;
  hurry(): void;
  flush(): Promise<boolean>;
  close(): void;
}

export function textSaver(o: {
  key: string;
  save: (text: string, base: string) => Promise<string>;
  onState: (state: SaveState) => void;
  onConflict?: (c: TextConflict) => void;
  delay?: number;
  retryDelay?: number;
}): TextSaver {
  const { delay = 800, retryDelay = 2500 } = o;
  let saved = "";
  let text = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy: Promise<void> | null = null;
  let closed = false;
  let edited = false;
  let outdated = false;
  let version = "";
  const unanswered = new Set<string>();

  const say = (state: SaveState): void => {
    if (!closed) o.onState(outdated ? "error" : state);
  };

  const baseKey = `${o.key}.base`;
  const seen = (): string[] => readDraft(baseKey).split(" ").filter(Boolean);
  const see = (known: string): void => {
    const all = seen();
    const print = textPrint(known);
    if (!all.includes(print)) saveDraft(baseKey, [...all, print].join(" "));
  };
  const drop = (): void => {
    dropDraft(o.key);
    dropDraft(baseKey);
  };
  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const later = (ms: number): void => {
    stop();
    timer = setTimeout(() => void push(), ms);
  };

  async function send(sending: string): Promise<void> {
    say("saving");
    see(sending);
    let failed = false;
    let stale: TextConflict | null = null;
    try {
      version = await o.save(sending, version);
      saved = sending;
      unanswered.clear();
      if (readDraft(o.key) === sending) drop();
    } catch (err) {
      failed = true;
      if (err instanceof StaleText) stale = err.conflict;
      else unanswered.add(sending);
    }
    busy = null;
    if (stale) await settleConflict(stale);
    else if (closed) {
      if (text !== sending) await push();
    } else if (failed) {
      say("error");
      later(retryDelay);
    } else if (text !== saved) {
      say("dirty");
      later(delay);
    } else say("saved");
  }

  async function settleConflict(c: TextConflict): Promise<void> {
    saved = c.current;
    version = c.version;
    if (unanswered.has(c.current)) {
      unanswered.clear();
      if (text === saved) {
        drop();
        say("saved");
      } else await push();
      return;
    }
    outdated = true;
    if (!readDraft(o.key)) saveDraft(o.key, text);
    say("error");
    o.onConflict?.(c);
  }

  function push(): Promise<void> {
    stop();
    if (busy) return busy;
    if (text === saved || outdated) return Promise.resolve();
    busy = send(text);
    return busy;
  }

  async function flush(): Promise<boolean> {
    if (busy) await busy;
    await push();
    return text === saved;
  }

  return {
    start(held, shown = held, heldVersion = "") {
      stop();
      version = heldVersion;
      unanswered.clear();
      saved = held;
      text = shown;
      edited = false;
      outdated = text !== saved && !seen().includes(textPrint(saved));
      if (text === saved) drop();
      say(text === saved ? "idle" : "error");
    },
    edit(next) {
      if (closed) {
        const kept = readDraft(o.key);
        if (kept && kept !== text) return;
      }
      text = next;
      edited = true;
      if (text === saved && !busy) {
        stop();
        outdated = false;
        drop();
        say("idle");
        return;
      }
      saveDraft(o.key, text);
      if (!outdated) see(saved);
      if (closed) {
        void push();
        return;
      }
      say("dirty");
      if (!outdated) later(delay);
    },
    isDirty: () => text !== saved,
    outdated: () => outdated,
    replace() {
      if (outdated) see(saved);
      outdated = false;
      return flush();
    },
    hurry() {
      if (timer !== null) void push();
    },
    flush,
    close() {
      stop();
      closed = true;
      if (edited) void push();
    },
  };
}
