import { describe, expect, it } from "vitest";
import { freshState } from "./freshness";
import { latest } from "./page";
import { answerOf, freshAnswer, sideRead, taskLoads } from "./task-loads";

interface T {
  id: string;
  parent_id?: string;
}

function gate<V>() {
  let resolve!: (v: V) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<V>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const asked = new Map<string, Array<ReturnType<typeof gate<T>>>>();
  const page = new AbortController();
  const ask = (id: string) => {
    const g = gate<T>();
    asked.set(id, [...(asked.get(id) ?? []), g]);
    return g.promise;
  };
  const loads = taskLoads<T>({
    task: ask,
    parent: (task) => ask(task.parent_id ?? ""),
    page: page.signal,
  });
  const answer = (id: string, task: T = { id }, nth = 0) => asked.get(id)?.[nth].resolve(task);
  const fail = (id: string) => asked.get(id)?.[0].reject(new Error("boom"));
  return { loads, page, asked, answer, fail };
}

describe("taskLoads", () => {
  it("drops the first task when the second was asked for, whatever answers last", async () => {
    const { loads, answer } = setup();
    const a = loads.open("a");
    const b = loads.open("b");
    answer("b");
    expect(await b).toEqual({ task: { id: "b" }, parent: null });
    answer("a");
    expect(await a).toBeNull();
  });

  it("hands the task over only with its parent", async () => {
    const { loads, answer } = setup();
    const a = loads.open("a");
    answer("a", { id: "a", parent_id: "p" });
    await Promise.resolve();
    await Promise.resolve();
    const b = loads.open("b");
    answer("p");
    expect(await a).toBeNull();
    answer("b", { id: "b", parent_id: "p" });
    await new Promise((r) => setTimeout(r));
    answer("p", { id: "p" }, 1);
    expect(await b).toEqual({ task: { id: "b", parent_id: "p" }, parent: { id: "p" } });
  });

  it("does not let a refresh of the old task cancel the one on its way", async () => {
    const { loads, asked, answer } = setup();
    const b = loads.open("b");
    expect(await loads.refresh("a")).toBeNull();
    expect(asked.has("a")).toBe(false);
    answer("b");
    expect((await b)?.task.id).toBe("b");
    const again = loads.refresh("b");
    answer("b", { id: "b" }, 1);
    expect((await again)?.task.id).toBe("b");
  });

  it("drops a refresh that answers after another task was opened", async () => {
    const { loads, answer } = setup();
    const refresh = loads.refresh("a");
    const b = loads.open("b");
    answer("a");
    answer("b");
    expect(await refresh).toBeNull();
    expect((await b)?.task.id).toBe("b");
  });

  it("opens nothing once the panel closed or the page was left", async () => {
    const { loads, page, answer } = setup();
    const a = loads.open("a");
    loads.cancel();
    answer("a");
    expect(await a).toBeNull();
    const b = loads.open("b");
    page.abort();
    answer("b");
    expect(await b).toBeNull();
  });

  it("tells a failure from a cancelled read, and can refresh after either", async () => {
    const { loads, fail, answer } = setup();
    const a = loads.open("a");
    fail("a");
    await expect(a).rejects.toThrow("boom");
    const b = loads.open("b");
    const c = loads.open("c");
    fail("b");
    expect(await b).toBeNull();
    answer("c");
    await c;
    const again = loads.refresh("c");
    answer("c", { id: "c" }, 1);
    expect((await again)?.task.id).toBe("c");
  });
});

describe("board answers", () => {
  it("keeps the old board's late answer from the new board", async () => {
    const next = latest(new AbortController().signal);
    const old = gate<string[]>();
    const first = answerOf(next(), old.promise);
    const second = answerOf(next(), Promise.resolve(["new"]));
    old.resolve(["old"]);
    expect(await first).toBeNull();
    expect(await second).toEqual(["new"]);
  });

  it("does not call the board stale for a read it cancelled", async () => {
    const next = latest(new AbortController().signal);
    const freshness = freshState();
    const old = gate<string[]>();
    const first = freshAnswer(next(), { current: [], freshness, fetch: () => old.promise });
    const turn = next();
    old.reject(new Error("aborted"));
    expect(await first).toBeNull();
    expect(freshness.stale).toBe(false);

    const failing = freshAnswer(turn, {
      current: [],
      freshness,
      fetch: () => Promise.reject(new Error("down")),
    });
    await expect(failing).rejects.toThrow("down");
    expect(freshness).toMatchObject({ stale: true, failures: 1, lastError: "down" });
  });
});

describe("sideRead", () => {
  function side() {
    const asked: Array<ReturnType<typeof gate<string>>> = [];
    const types = sideRead(() => {
      const g = gate<string>();
      asked.push(g);
      return g.promise;
    }, new AbortController().signal);
    return { asked, types };
  }

  it("keeps the error until an attempt succeeds", async () => {
    const { asked, types } = side();
    const first = types.read("b1");
    asked[0].reject(new Error("boom"));
    expect(await first).toBeNull();
    expect(types.error).toBe("boom");
    const second = types.read("b1");
    expect(types.error).toBe("boom");
    asked[1].resolve("bug");
    expect(await second).toBe("bug");
    expect(types.error).toBe("");
  });

  it("ignores the attempt of a board that was left", async () => {
    const { asked, types } = side();
    const late = types.read("b1");
    types.forget();
    asked[0].reject(new Error("boom"));
    expect(await late).toBeNull();
    expect(types.error).toBe("");
  });

  it("does not let the main read clear it", async () => {
    const { asked, types } = side();
    const failed = types.read("b1");
    asked[0].reject(new Error("boom"));
    await failed;
    const freshness = freshState();
    const turn = latest(new AbortController().signal)();
    await freshAnswer(turn, { current: [], freshness, fetch: () => Promise.resolve([]) });
    expect(freshness.stale).toBe(false);
    expect(types.error).toBe("boom");
  });
});
