export const OWNER_KEY = "octopus.drafts-owner";
const DRAFTS = "octopus.drafts.";
const UNOWNED = "octopus.draft.";

export const draftStorageKey = (owner: string, key: string): string => `${DRAFTS}${owner}.${key}`;

interface Confirmed {
  session: string;
  owner: string;
}

let last: Confirmed | null = null;

export function textPrint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}.${(h >>> 0).toString(36)}`;
}

function removeStored(drop: (key: string) => boolean): void {
  try {
    Object.keys(sessionStorage)
      .filter(drop)
      .forEach((key) => sessionStorage.removeItem(key));
  } catch {
    return;
  }
}
removeStored((key) => key.startsWith(UNOWNED));

function stored(): Confirmed | null {
  try {
    return JSON.parse(sessionStorage.getItem(OWNER_KEY) ?? "null") as Confirmed | null;
  } catch {
    return null;
  }
}

export function confirmedOwner(session: string | null): string {
  const print = textPrint(session ?? "");
  if (!last && session) last = stored()?.session === print ? stored() : null;
  return last?.session === print ? last.owner : "";
}

export const lastOwner = (): string => last?.owner ?? "";

export function setDraftOwner(session: string | null, owner: string): void {
  last = { session: textPrint(session ?? ""), owner };
  const person = DRAFTS + owner.slice(0, owner.indexOf("/") + 1);
  removeStored((key) => key.startsWith(DRAFTS) && !key.startsWith(person));
  try {
    sessionStorage.setItem(OWNER_KEY, JSON.stringify(last));
  } catch {
    return;
  }
}

export function forgetDrafts(): void {
  last = null;
  removeStored((key) => key.startsWith(DRAFTS) || key === OWNER_KEY);
}
