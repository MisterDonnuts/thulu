const open = new Map<string, number>();
const listeners = new Set<(chatId: string) => void>();

export function readingChat(chatId: string): () => void {
  if (!chatId) return () => undefined;
  open.set(chatId, (open.get(chatId) ?? 0) + 1);
  for (const fn of listeners) fn(chatId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (open.get(chatId) ?? 1) - 1;
    if (n > 0) open.set(chatId, n);
    else open.delete(chatId);
  };
}

export function isReadingChat(chatId: string): boolean {
  return open.has(chatId);
}

export function onReadingChat(fn: (chatId: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
