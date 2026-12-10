import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../api";
import { DiffCache, diffPath, fetchDiff } from "./fetch";

function resp(status: number, body?: unknown, etag?: string): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: etag ? { ETag: etag } : {},
  });
}

describe("diffPath", () => {
  it("builds the query", () => {
    expect(diffPath("t 1")).toBe("/tasks/t%201/diff");
    expect(diffPath("t", { stat: true, from: "mine" })).toBe("/tasks/t/diff?from=mine&stat=1");
    expect(diffPath("t", { project: "p", path: "a b.ts" })).toBe(
      "/tasks/t/diff?project=p&path=a+b.ts",
    );
  });
});

describe("fetchDiff", () => {
  it("sends If-None-Match and returns a 304 without parsing", async () => {
    const f = vi.fn((..._a: Parameters<typeof fetch>) => Promise.resolve(resp(304)));
    const r = await fetchDiff("t", {}, 'W/"d1-x"', { fetch: f, base: "" });
    expect(r).toEqual({ status: 304 });
    const init = f.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["If-None-Match"]).toBe('W/"d1-x"');
    expect(init.credentials).toBe("include");
  });

  it("returns the body and the ETag", async () => {
    const f = vi.fn((..._a: Parameters<typeof fetch>) =>
      Promise.resolve(resp(200, { projects: [] }, 'W/"d1-y"')),
    );
    const r = await fetchDiff("t", { stat: true }, undefined, { fetch: f, base: "/api" });
    expect(r).toEqual({ status: 200, body: { projects: [] }, etag: 'W/"d1-y"' });
    expect(f.mock.calls[0][0]).toBe("/api/tasks/t/diff?stat=1");
  });

  it("retries once on 401 after recovering", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(resp(401, { error: "no" }))
      .mockResolvedValueOnce(resp(200, { projects: [] }, "e"));
    const recover = vi.fn(() => Promise.resolve(true));
    const r = await fetchDiff("t", {}, undefined, { fetch: f, recover, base: "" });
    expect(r.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("throws an ApiError with the body's error", async () => {
    const f = vi.fn(() => Promise.resolve(resp(404, { error: "Thulu no tiene esa rama" })));
    await expect(fetchDiff("t", {}, undefined, { fetch: f, base: "" })).rejects.toMatchObject({
      status: 404,
      message: "Thulu no tiene esa rama",
    });
    await expect(fetchDiff("t", {}, undefined, { fetch: f, base: "" })).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});

describe("DiffCache", () => {
  it("answers a 304 with the kept body and refetches when nothing is kept", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ status: 200, body: { projects: [] }, etag: "e1" })
      .mockResolvedValueOnce({ status: 304 })
      .mockResolvedValueOnce({ status: 304 })
      .mockResolvedValueOnce({ status: 200, body: { projects: [], mine: null }, etag: "e2" });
    const c = new DiffCache(fetcher);
    expect(await c.get("t")).toEqual({ projects: [] });
    expect(await c.get("t")).toEqual({ projects: [] });
    expect(fetcher.mock.calls[1][2]).toBe("e1");
    expect(await c.get("t", { stat: true })).toEqual({ projects: [], mine: null });
    expect(fetcher.mock.calls[3][2]).toBeUndefined();
  });
});
