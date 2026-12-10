// Chats a view shows outside the chat panel, such as Pruebas → Nuevo caso: what lands in them while
// the view is open is read there, so the panel's unread count leaves them out.

const open = new Map<string, number>();
const listeners = new Set<(chatId: string) => void>();

// readingChat marks the chat as read for as long as the view shows it; call the returned function
// when the view goes. Two views of the same chat each hold their own mark.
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

// onReadingChat calls fn each time a view starts showing a chat: what it had unread is read now.
export function onReadingChat(fn: (chatId: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
