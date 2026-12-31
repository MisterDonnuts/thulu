import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function load() {
  vi.resetModules();
  return import("./api");
}

let status: number;

beforeEach(() => {
  status = 200;
  vi.stubGlobal("fetch", () =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ "X-Next-Cursor": "c1" }),
      json: () => Promise.resolve(status >= 400 ? { error: "nope" } : {}),
      text: () => Promise.resolve(""),
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiWriteCount", () => {
  it("counts each write the daemon accepts, and no read", async () => {
    const { api, apiWriteCount } = await load();
    expect(apiWriteCount()).toBe(0);
    await api.get("/tasks");
    expect(apiWriteCount()).toBe(0);
    await api.post("/tasks", { title: "x" });
    await api.patch("/tasks/1", { title: "y" });
    await api.put("/boards/b", {});
    await api.del("/tasks/1");
    await api.putText("/types/a/prompt", "hi");
    expect(apiWriteCount()).toBe(5);
  });

  it("leaves a rejected write out", async () => {
    const { api, apiWriteCount } = await load();
    status = 409;
    await expect(api.post("/tasks", {})).rejects.toThrow("nope");
    expect(apiWriteCount()).toBe(0);
  });

  it("leaves live-stream subscriptions out", async () => {
    const { api, apiWriteCount } = await load();
    await api.control("/events/s1/subscribe", { topics: ["tasks"] });
    expect(apiWriteCount()).toBe(0);
  });
});

describe("shared reads", () => {
  const counting = () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ items: [1] }),
      });
    });
    return calls;
  };

  it("sends one request for the same read, and gives each caller its own copy", async () => {
    const calls = counting();
    const { api } = await load();
    const [a, b] = await Promise.all([
      api.get<{ items: number[] }>("/boards"),
      api.get<{ items: number[] }>("/boards"),
    ]);
    a.items.push(2);
    expect(b.items).toEqual([1]);
    expect(calls).toHaveLength(1);
    await api.get("/boards");
    expect(calls).toHaveLength(2);
  });

  it("does not hand a read already on its way to someone who asks later", async () => {
    const answers: Array<(items: number[]) => void> = [];
    vi.stubGlobal(
      "fetch",
      () =>
        new Promise((resolve) =>
          answers.push((items) =>
            resolve({ ok: true, status: 200, json: () => Promise.resolve({ items }) }),
          ),
        ),
    );
    const { api } = await load();
    const before = api.get("/chats");
    await new Promise((done) => setTimeout(done, 5));
    const after = api.get("/chats");
    expect(answers).toHaveLength(2);
    answers[0]([]);
    answers[1]([1]);
    expect([await before, await after]).toEqual([{ items: [] }, { items: [1] }]);
  });

  it("does not hand a read from before a write to someone who asks after it", async () => {
    const calls = counting();
    const { api } = await load();
    const before = api.get("/boards");
    await api.post("/boards", {});
    await Promise.all([before, api.get("/boards")]);
    expect(calls.filter((c) => c.startsWith("GET"))).toHaveLength(2);
  });

  it("reuses a recent answer until this tab writes", async () => {
    const calls = counting();
    const { api } = await load();
    await api.recent("/boards");
    await api.recent("/boards");
    expect(calls).toHaveLength(1);
    await api.put("/boards/b", {});
    await api.recent("/boards");
    expect(calls).toHaveLength(3);
  });

  it("passes the signal on", async () => {
    const seen: unknown[] = [];
    vi.stubGlobal("fetch", (_: string, init?: RequestInit) => {
      seen.push(init?.signal);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    });
    const { api } = await load();
    const { signal } = new AbortController();
    await api.get("/x", { signal });
    expect(seen).toEqual([signal]);
  });
});

describe("api.page", () => {
  it("gives the cursor of the next page with the rows", async () => {
    const { api } = await load();
    expect(await api.page("/audit?limit=2")).toEqual({ data: {}, cursor: "c1" });
  });
});
