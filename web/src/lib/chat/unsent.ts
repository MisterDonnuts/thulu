import { t } from "../../i18n";
import { ApiError } from "../api";
import { readDraft, saveDraft } from "../drafts";
import { looksSecret } from "../secret-text";

export interface Unsent {
  id: string;
  text: string;
  after: string | null;
  error: string;
  boxed: boolean;
}

export interface Kept {
  id: string;
  text: string;
  mine: boolean;
  queued?: boolean;
}

export interface UnsentBox {
  value: string;
  readonly sending: boolean;
  giveBack: (text: string) => void;
  sendInstead: (text: string) => void;
  setUnsent: (error: string | null) => void;
}

export interface OutboxOptions {
  key: string;
  box: UnsentBox;
  known: () => Kept[] | null;
  read: () => Promise<Kept[]>;
  onArrived: () => void;
}

const onTheWay = new Set<string>();
let started = 0;
const showing = new Set<Outbox>();

export function joinDrafts(first: string, then: string): string {
  return then.trim() ? `${first}\n\n${then}` : first;
}

export function withoutText(box: string, text: string): string {
  const all = `\n\n${box.trim()}\n\n`;
  const at = all.indexOf(`\n\n${text}\n\n`);
  if (at < 0) return box;
  return `${all.slice(0, at)}\n\n${all.slice(at + text.length + 4)}`.trim();
}

export function refusalText(e: unknown): string {
  return e instanceof ApiError ? e.message : t("common.status.daemon_offline");
}

const holds = (box: string, text: string) => `\n\n${box.trim()}\n\n`.includes(`\n\n${text}\n\n`);

export function lastID(kept: readonly Kept[] | null): string | null {
  return kept ? (kept.findLast((k) => !k.queued)?.id ?? "") : null;
}

export function arrived(list: readonly Unsent[], kept: readonly Kept[]): Unsent[] {
  const used = new Set<number>();
  return list.filter((u) => {
    if (u.after === null) return false;
    const from = kept.findIndex((k) => k.id === u.after) + 1;
    const at = kept.findIndex(
      (k, i) => i >= from && !used.has(i) && k.mine && k.text.trim() === u.text,
    );
    if (at >= 0) used.add(at);
    return at >= 0;
  });
}

export function unsentOf(key: string): Unsent[] {
  try {
    const list: unknown = JSON.parse(readDraft(key) || "[]");
    return Array.isArray(list) ? (list as Unsent[]) : [];
  } catch {
    return [];
  }
}

function keep(key: string, list: readonly Unsent[]): void {
  const secret = list.some((u) => looksSecret(u.text));
  saveDraft(key, list.length ? JSON.stringify(list) : "", { secret });
}

export function forgetUnsent(key: string): void {
  if (unsentOf(key).length) keep(key, []);
}

export class Outbox {
  private readonly o: OutboxOptions;
  private key: string;

  constructor(o: OutboxOptions) {
    this.o = o;
    this.key = o.key;
    showing.add(this);
  }

  destroy(): void {
    showing.delete(this);
    this.change((u) => (onTheWay.has(u.id) ? { ...u, boxed: false } : u));
  }

  moveTo(key: string, after: string | null): void {
    const list = unsentOf(this.key);
    keep(this.key, []);
    this.key = key;
    keep(key, [...unsentOf(key), ...list.map((u) => ({ ...u, after }))]);
  }

  typed(text: string): void {
    if (text.trim() || !this.resting().some((u) => u.boxed)) return;
    this.dropBoxed();
    this.o.box.setUnsent(null);
  }

  discard(): void {
    const { box } = this.o;
    const boxed = this.resting().filter((u) => u.boxed);
    const left = boxed.reduce((text, u) => withoutText(text, u.text), box.value);
    this.dropBoxed();
    box.setUnsent(null);
    box.value = left === box.value ? "" : left;
  }

  settle(kept: readonly Kept[] | null): void {
    const { box } = this.o;
    const gone = new Set(arrived(this.resting(), kept ?? []).map((u) => u.id));
    for (const u of unsentOf(this.key))
      if (gone.has(u.id) && u.boxed) box.value = withoutText(box.value, u.text);
    const now = box.value;
    this.change((u) =>
      onTheWay.has(u.id) || (!gone.has(u.id) && (!u.boxed || holds(now, u.text))) ? u : null,
    );
    if (!box.sending) this.takeBack();
    this.show();
  }

  async submit(
    text: string,
    send: (text: string, key: string) => Promise<string | null>,
  ): Promise<boolean> {
    const { box } = this.o;
    let left = text;
    let known = this.o.known();
    let id = `${Date.now()}.${++started}.${Math.random().toString(36).slice(2, 8)}`;
    if (this.resting().some((u) => u.boxed)) {
      try {
        known = await this.o.read();
      } catch (e) {
        this.fail(refusalText(e));
        return false;
      }
      for (const u of arrived(this.resting(), known)) left = withoutText(left, u.text);
      id = this.resting().find((u) => u.boxed && u.text === left)?.id ?? id;
      this.dropBoxed();
      if (!left) {
        this.o.onArrived();
        return true;
      }
      if (left !== text) box.sendInstead(left);
    }
    if (showing.has(this)) box.setUnsent(null);
    const boxed = showing.has(this);
    onTheWay.add(id);
    keep(this.key, [
      ...unsentOf(this.key),
      { id, text: left, after: lastID(known), error: "", boxed },
    ]);
    const error = await send(left, id).finally(() => onTheWay.delete(id));
    const here = unsentOf(this.key).filter((u) => u.id === id);
    if (error === null || arrived(here, this.o.known() ?? []).length) {
      this.change((u) => (u.id === id ? null : u));
      return true;
    }
    this.change((u) => (u.id === id ? { ...u, error } : u));
    if (showing.has(this)) {
      this.show();
      return false;
    }
    for (const other of showing) if (other.key === this.key) other.returned();
    return false;
  }

  returned(): void {
    if (this.o.box.sending) return;
    this.takeBack();
    this.show();
  }

  private resting(): Unsent[] {
    return unsentOf(this.key).filter((u) => !onTheWay.has(u.id));
  }

  private change(to: (u: Unsent) => Unsent | null): void {
    const list = unsentOf(this.key);
    if (list.length)
      keep(
        this.key,
        list.flatMap((u) => to(u) ?? []),
      );
  }

  private dropBoxed(): void {
    this.change((u) => (u.boxed && !onTheWay.has(u.id) ? null : u));
  }

  private takeBack(): void {
    const back = this.resting().filter((u) => !u.boxed);
    if (!back.length) return;
    this.change((u) => (onTheWay.has(u.id) ? u : { ...u, boxed: true }));
    this.o.box.giveBack(back.map((u) => u.text).join("\n\n"));
  }

  private show(): void {
    this.o.box.setUnsent(this.resting().findLast((u) => u.boxed)?.error ?? null);
  }

  private fail(error: string): void {
    this.change((u) => (u.boxed && !onTheWay.has(u.id) ? { ...u, error } : u));
    this.show();
  }
}
