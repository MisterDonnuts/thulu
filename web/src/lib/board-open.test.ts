import { describe, expect, it, vi } from "vitest";
import { boardOpener } from "./board-open";
import { latest } from "./page";
import { answerOf } from "./task-loads";

interface Read {
  id: string;
  ok: () => void;
  fail: (err: Error) => void;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(o: { start?: () => Promise<void>; mount?: () => Promise<void> } = {}) {
  const page = new AbortController();
  const nextFlow = latest(page.signal);
  const reads: Read[] = [];
  const log: string[] = [];
  const failed = vi.fn();
  let board = "";
  const opener = boardOpener({
    next: latest(page.signal),
    reset: () => log.push("reset"),
    start: async () => {
      log.push("start");
      await o.start?.();
      board ||= "a";
    },
    flow: async () => {
      const id = board;
      const read = new Promise<true>((ok, fail) => reads.push({ id, ok: () => ok(true), fail }));
      return (await answerOf(nextFlow(), read)) ?? false;
    },
    failed,
    mount: async () => {
      log.push("mount");
      await o.mount?.();
    },
    cards: () => {
      log.push("cards");
      return Promise.resolve();
    },
    arrive: () => log.push("arrive"),
  });
  const open = async (id = "") => {
    board = id || board;
    const done = opener();
    await flush();
    return { done };
  };
  const times = (what: string) => log.filter((x) => x === what).length;
  return { page, reads, log, failed, open, times };
}

describe("opening a board", () => {
  it("sets the page up once, with the first board and not with the next ones", async () => {
    const b = setup();
    const first = await b.open();
    b.reads[0].ok();
    await first.done;
    expect(b.log).toEqual(["reset", "start", "mount", "cards", "arrive"]);
    const second = await b.open("b");
    b.reads[1].ok();
    await second.done;
    expect(b.log.slice(5)).toEqual(["reset", "cards"]);
  });

  it("sets the page up when another board is picked before the first one loads", async () => {
    const b = setup();
    const both = [await b.open(), await b.open("b")];
    b.reads[0].ok();
    b.reads[1].ok();
    await Promise.all(both.map((x) => x.done));
    expect(b.reads.map((r) => r.id)).toEqual(["a", "b"]);
    expect([b.times("mount"), b.times("cards"), b.times("arrive")]).toEqual([1, 1, 1]);
  });

  it("sets the page up once when another board is picked while the editor mounts", async () => {
    let mounted = (): void => undefined;
    const b = setup({ mount: () => new Promise((r) => (mounted = r)) });
    const first = await b.open();
    b.reads[0].ok();
    await flush();
    const second = await b.open("b");
    mounted();
    await flush();
    expect(b.times("arrive")).toBe(0);
    b.reads[1].ok();
    await Promise.all([first.done, second.done]);
    expect([b.times("mount"), b.times("cards"), b.times("arrive")]).toEqual([1, 1, 1]);
  });

  it("shows why the first read failed, and finishes the setup after a good retry", async () => {
    const b = setup();
    const first = await b.open();
    const err = new Error("offline");
    b.reads[0].fail(err);
    await first.done;
    expect(b.failed).toHaveBeenCalledWith(err);
    expect(b.times("mount") + b.times("arrive")).toBe(0);
    const retry = await b.open();
    b.reads[1].ok();
    await retry.done;
    expect([b.times("start"), b.times("mount"), b.times("arrive")]).toEqual([1, 1, 1]);
  });

  it("shows why the list of boards failed, and reads it again on retry", async () => {
    const err = new Error("offline");
    let down = true;
    const b = setup({ start: () => (down ? Promise.reject(err) : Promise.resolve()) });
    await (
      await b.open()
    ).done;
    expect(b.failed).toHaveBeenCalledWith(err);
    expect(b.reads).toHaveLength(0);
    down = false;
    const retry = await b.open();
    b.reads[0].ok();
    await retry.done;
    expect(b.log.slice(2)).toEqual(["reset", "start", "mount", "cards", "arrive"]);
    expect(b.failed).toHaveBeenCalledTimes(1);
  });

  it("reads the list once for a board picked while it is on its way", async () => {
    let listed = (): void => undefined;
    const b = setup({ start: () => new Promise((r) => (listed = r)) });
    const first = await b.open();
    const second = await b.open("b");
    listed();
    await flush();
    expect(b.reads.map((r) => r.id)).toEqual(["b"]);
    b.reads[0].ok();
    await Promise.all([first.done, second.done]);
    expect([b.times("start"), b.times("mount"), b.times("arrive")]).toEqual([1, 1, 1]);
  });

  it("does nothing more once the page was left", async () => {
    const b = setup();
    const first = await b.open();
    b.page.abort();
    b.reads[0].fail(new Error("aborted"));
    await first.done;
    expect(b.failed).not.toHaveBeenCalled();
    expect(b.log).toEqual(["reset", "start"]);
  });
});
