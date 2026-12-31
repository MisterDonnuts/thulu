import { fillHistoryList, type HistoryRowOptions } from "./ui/history";
import { focusRow, logFootHTML, type LogEntry, type LogFoot, type LogPages } from "./ui/log";

export interface Page<T> {
  items: T[];
  cursor: string;
}

export interface PageAsk {
  limit: number;
  cursor: string;
  signal?: AbortSignal;
}

export interface PagedOptions<T> {
  id: (item: T) => string;
  size: number;
  max: number;
  load: (ask: PageAsk) => Promise<Page<T>>;
}

export interface Paged<T> {
  items: () => T[];
  more: () => boolean;
  update: (id: string, change: (item: T) => T) => void;
  refresh: (signal?: AbortSignal) => Promise<boolean>;
  older: () => Promise<void>;
}

export function pagedList<T>(o: PagedOptions<T>): Paged<T> {
  let items: T[] = [];
  let cursor = "";
  let round = 0;
  return {
    items: () => items,
    more: () => cursor !== "",
    update(id, change) {
      items = items.map((it) => (o.id(it) === id ? change(it) : it));
    },
    async refresh(signal) {
      const mine = ++round;
      const limit = Math.min(Math.max(items.length, o.size), o.max);
      const page = await o.load({ limit, cursor: "", signal });
      if (signal?.aborted || mine !== round) return false;
      const fresh = new Set(page.items.map(o.id));
      const joint = items.findLastIndex((it) => fresh.has(o.id(it)));
      const rest = joint < 0 ? [] : items.slice(joint + 1);
      items = [...page.items, ...rest];
      if (!rest.length) cursor = page.cursor;
      return true;
    },
    async older() {
      const from = cursor;
      if (!from) return;
      const page = await o.load({ limit: o.size, cursor: from });
      if (cursor !== from) return;
      const have = new Set(items.map(o.id));
      items = [...items, ...page.items.filter((it) => !have.has(o.id(it)))];
      cursor = page.cursor;
    },
  };
}

export function logPages<T>(list: Paged<T>, entry: (item: T) => LogEntry): LogPages {
  return { entries: () => list.items().map(entry), more: list.more, older: list.older };
}

const tableRows = (host: HTMLElement) =>
  host.previousElementSibling?.querySelectorAll<HTMLElement>("tbody > tr") ?? [];

export function tableFoot(
  host: HTMLElement,
  o: {
    state: () => LogFoot;
    more: () => Promise<unknown>;
    rows?: () => Iterable<HTMLElement>;
  },
): () => void {
  let busy = false;
  let failed = false;
  const rows = () => Array.from(o.rows ? o.rows() : tableRows(host));
  const draw = () => {
    host.innerHTML = logFootHTML({ ...o.state(), busy, failed });
  };
  host.addEventListener("click", (ev) => {
    if (busy || !(ev.target as Element).closest("[data-log-more]")) return;
    void (async () => {
      const before = rows().length;
      busy = true;
      failed = false;
      draw();
      try {
        await o.more();
      } catch {
        failed = true;
      }
      busy = false;
      draw();
      const button = host.querySelector<HTMLElement>("[data-log-more]");
      if (button) button.focus({ preventScroll: true });
      else focusRow(rows()[before] ?? rows().at(-1));
    })();
  });
  return draw;
}

export interface PagedHistoryOptions<T> {
  pages: Paged<T>;
  row: (item: T) => HistoryRowOptions;
  none: string;
  onPick: (item: T) => void;
}

export async function fillPagedHistory<T>(
  list: HTMLElement,
  o: PagedHistoryOptions<T>,
): Promise<void> {
  await o.pages.refresh();
  const foot = document.createElement("li");
  let picked = -1;
  let unbind: (() => void) | undefined;
  const draw = () => {
    unbind?.();
    const items = o.pages.items();
    const rows = items.map((item, i) => ({ ...o.row(item), current: i === picked }));
    unbind = fillHistoryList(list, rows, {
      none: o.none,
      onPick: (i) => {
        picked = i;
        o.onPick(items[i]);
      },
    });
    if (o.pages.more()) list.append(foot);
  };
  const drawFoot = tableFoot(foot, {
    state: () => ({ server: o.pages.more() }),
    rows: () => list.querySelectorAll<HTMLElement>("[data-rev]"),
    more: async () => {
      await o.pages.older();
      draw();
    },
  });
  draw();
  drawFoot();
}
