// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fillPagedHistory,
  logPages,
  pagedList,
  tableFoot,
  type Page,
  type PageAsk,
  type Paged,
} from "./paged";
import { bindLogs, forgetLogs, logHTML } from "./ui/log";

function server(all: number[]) {
  const asks: PageAsk[] = [];
  const load = (ask: PageAsk): Promise<Page<number>> => {
    asks.push(ask);
    const from = ask.cursor ? all.indexOf(Number(ask.cursor)) + 1 : 0;
    const items = all.slice(from, from + ask.limit);
    const more = from + ask.limit < all.length;
    return Promise.resolve({ items, cursor: more ? String(items.at(-1)) : "" });
  };
  return { all, asks, load };
}
const down = (from: number, n: number) => Array.from({ length: n }, (_, i) => from - i);
const list = (load: (ask: PageAsk) => Promise<Page<number>>, max = 100) =>
  pagedList<number>({ id: String, size: 3, max, load });

describe("pagedList", () => {
  it("walks every row once while new ones arrive on top", async () => {
    const s = server(down(9, 9));
    const l = list(s.load);
    await l.refresh();
    await l.older();
    s.all.unshift(11, 10);
    await l.refresh();
    expect(l.items()).toEqual([11, 10, 9, 8, 7, 6, 5, 4]);
    await l.older();
    expect(l.items()).toEqual(down(11, 11));
    expect(l.more()).toBe(false);
  });

  it("reads again all it holds, up to what the server sends", async () => {
    const s = server(down(20, 20));
    const l = list(s.load, 5);
    await l.refresh();
    await l.older();
    await l.refresh();
    expect(s.asks.at(-1)?.limit).toBe(5);
    expect(l.items()).toEqual(down(20, 6));
    await l.older();
    expect(l.items()).toEqual(down(20, 9));
  });

  it("starts over when what it held no longer follows", async () => {
    const s = server(down(9, 9));
    const l = list(s.load);
    await l.refresh();
    s.all.unshift(...down(30, 21));
    await l.refresh();
    expect(l.items()).toEqual([30, 29, 28]);
    await l.older();
    expect(l.items()).toEqual(down(30, 6));
  });

  it("drops an answer that a newer read or the page's end overtook", async () => {
    const waits: Array<(p: Page<number>) => void> = [];
    const l = list(() => new Promise((ok) => waits.push(ok)));
    const a = l.refresh();
    const b = l.refresh();
    waits[1]({ items: [2], cursor: "" });
    waits[0]({ items: [1], cursor: "" });
    expect([await a, await b]).toEqual([false, true]);
    expect(l.items()).toEqual([2]);
    const gone = new AbortController();
    const c = l.refresh(gone.signal);
    gone.abort();
    waits[2]({ items: [3], cursor: "" });
    expect(await c).toBe(false);
  });
});

describe("tableFoot", () => {
  it("says it failed and lets the person ask again", async () => {
    document.body.innerHTML = `<div id="f"></div>`;
    const host = document.getElementById("f") as HTMLElement;
    const button = () => host.querySelector("[data-log-more]") as HTMLButtonElement;
    const more = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    tableFoot(host, { state: () => ({ server: true }), more })();
    button().click();
    expect(button().disabled).toBe(true);
    await vi.waitFor(() => expect(host.querySelector(".log-failed")).not.toBeNull());
    button().click();
    await vi.waitFor(() => expect(host.querySelector(".log-failed")).toBeNull());
    expect(more).toHaveBeenCalledTimes(2);
  });

  it("keeps the focus on the table after its last page", async () => {
    document.body.innerHTML = `<div class="table-wrap"><table><tbody></tbody></table></div><div id="f"></div>`;
    const rows = document.querySelector("tbody") as HTMLElement;
    const host = document.getElementById("f") as HTMLElement;
    const s = server(down(5, 5));
    const l = list(s.load);
    const paint = () => {
      rows.innerHTML = l
        .items()
        .map((n) => `<tr><td>${n}</td></tr>`)
        .join("");
    };
    const draw = tableFoot(host, {
      state: () => ({ server: l.more() }),
      more: async () => {
        await l.older();
        paint();
      },
    });
    await l.refresh();
    paint();
    draw();
    host.querySelector<HTMLButtonElement>("[data-log-more]")?.click();
    await vi.waitFor(() => expect(rows.children).toHaveLength(5));
    await vi.waitFor(() => expect(host.querySelector("[data-log-more]")).toBeNull());
    expect(document.activeElement?.textContent).toBe("2");
  });
});

describe("logPages", () => {
  interface Run {
    id: number;
    status: string;
  }
  const running = (): Run[] => down(170, 170).map((id) => ({ id, status: "running" }));
  let runs = running();
  const open = () =>
    pagedList<Run>({
      id: (r) => String(r.id),
      size: 50,
      max: 200,
      load: ({ limit, cursor }) => {
        const from = cursor ? runs.findIndex((r) => String(r.id) === cursor) + 1 : 0;
        const items = runs.slice(from, from + limit);
        return Promise.resolve({
          items,
          cursor: from + limit < runs.length ? String(items.at(-1)?.id) : "",
        });
      },
    });
  const entry = (r: Run) => ({ key: String(r.id), title: r.status, bodyHTML: `run ${r.id}` });
  const draw = (l: Paged<Run>) => {
    document.body.innerHTML = logHTML({ key: "runs", label: "Runs", pages: logPages(l, entry) });
  };
  const rows = () => document.querySelectorAll(".log-entry").length;
  const more = () => document.querySelector<HTMLElement>("[data-log-more]");
  const extend = async (to: number) => {
    while (rows() < to) {
      const had = rows();
      more()?.click();
      await vi.waitFor(() => expect(rows()).toBeGreaterThan(had));
    }
  };
  beforeAll(() => bindLogs(document));
  beforeEach(() => {
    runs = running();
    forgetLogs();
  });

  it("never shows a row of a list that was replaced", async () => {
    const first = open();
    await first.refresh();
    draw(first);
    await extend(120);
    runs = runs.map((r) => ({ ...r, status: "done" }));
    const again = open();
    await again.refresh();
    draw(again);
    expect(rows()).toBe(50);
    expect(document.body.textContent).not.toContain("running");
    await extend(60);
    expect(document.body.textContent).not.toContain("running");
    expect(again.items()).toHaveLength(100);
  });

  it("keeps what a person extended and opened when the list is read again", async () => {
    const l = open();
    await l.refresh();
    draw(l);
    await extend(60);
    document.querySelectorAll<HTMLElement>("button.log-row").item(55).click();
    runs = runs.map((r) => ({ ...r, status: "done" }));
    await l.refresh();
    draw(l);
    expect(rows()).toBe(60);
    expect(document.body.textContent).not.toContain("running");
    const opened = document.querySelectorAll<HTMLElement>(".log-body").item(55);
    expect(opened.hidden).toBe(false);
  });
});

describe("fillPagedHistory", () => {
  const history = async (n: number) => {
    document.body.innerHTML = `<ul id="h"></ul>`;
    const host = document.getElementById("h") as HTMLElement;
    const picked: number[] = [];
    const s = server(down(n, n));
    await fillPagedHistory(host, {
      pages: list(s.load),
      row: (v) => ({ action: `v${v}` }),
      none: "Nothing yet",
      onPick: (v) => picked.push(v),
    });
    return { host, picked, rows: () => host.querySelectorAll<HTMLElement>("[data-rev]") };
  };

  it("offers the older revisions, keeps the one picked and focuses the first new one", async () => {
    const h = await history(5);
    expect(h.rows()).toHaveLength(3);
    h.rows().item(1).click();
    h.host.querySelector<HTMLElement>("[data-log-more]")?.click();
    await vi.waitFor(() => expect(h.rows()).toHaveLength(5));
    await vi.waitFor(() => expect(document.activeElement).toBe(h.rows().item(3)));
    expect(h.host.querySelector("[data-log-more]")).toBeNull();
    expect(h.host.querySelector('[aria-current="true"]')?.textContent).toContain("v4");
    h.rows().item(4).click();
    expect(h.picked).toEqual([4, 1]);
  });

  it("has nothing to offer when every revision is there", async () => {
    const h = await history(3);
    expect(h.host.querySelector("[data-log-more]")).toBeNull();
    expect(h.host.children).toHaveLength(3);
    expect((await history(0)).host.textContent).toContain("Nothing yet");
  });
});
