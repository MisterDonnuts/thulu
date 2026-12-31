import { confirmDraftOwner, draftOwner } from "./auth";
import { draftStorageKey, lastOwner } from "./draft-owner";
import { pageSignal } from "./page";
import { looksSecret } from "./secret-text";

const held = new Map<string, string>();

const early = new Map<string, { text: string; secret: boolean }>();

function ownerNow(): string {
  const owner = draftOwner();
  if (owner) keepEarly();
  else void draftsReady();
  return owner || lastOwner();
}

function keepEarly(): void {
  for (const [key, { text, secret }] of [...early]) {
    early.delete(key);
    saveDraft(key, text, { secret });
  }
}

export async function draftsReady(): Promise<void> {
  await confirmDraftOwner();
  if (draftOwner()) keepEarly();
}

export function readDraft(key: string): string {
  const owner = ownerNow();
  if (!owner) return early.get(key)?.text ?? "";
  const at = draftStorageKey(owner, key);
  const own = held.get(at);
  if (own !== undefined) return own;
  try {
    return sessionStorage.getItem(at) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(key: string, text: string, o: { secret?: boolean } = {}): void {
  const owner = ownerNow();
  const blank = !text.trim();
  if (!owner) {
    if (!blank || early.has(key)) early.set(key, { text, secret: o.secret === true });
    return;
  }
  const at = draftStorageKey(owner, key);
  held.delete(at);
  const secret = o.secret === true || looksSecret(text);
  try {
    if (blank || secret) sessionStorage.removeItem(at);
    else sessionStorage.setItem(at, text);
    if (secret && !blank) held.set(at, text);
  } catch {
    if (!blank) held.set(at, text);
  }
}

const OF_A_TASK = /^(?:title|brief|reply|thread|thread-apply|question)\./;

export function forgetHeldDrafts(): void {
  const start = draftStorageKey(lastOwner(), "");
  for (const at of [...held.keys()])
    if (!at.startsWith(start) || OF_A_TASK.test(at.slice(start.length))) held.delete(at);
}

export function dropDraft(key: string): void {
  saveDraft(key, "");
}

export function bindDraft(
  field: HTMLTextAreaElement | HTMLInputElement,
  key: () => string,
  signal: AbortSignal = pageSignal(),
): void {
  field.addEventListener("input", () => key() && saveDraft(key(), field.value), { signal });
}
