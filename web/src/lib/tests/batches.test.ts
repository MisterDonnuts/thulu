// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Batch } from "../tests-api";

const getBatch = vi.fn<(id: string) => Promise<Batch>>();
vi.mock("../tests-api", () => ({ getBatch: (id: string) => getBatch(id) }));

const { BATCH_POLL_MS, isLive, watchBatch } = await import("./batches");
const { batch } = await import("./fixtures.test");

describe("watchBatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getBatch.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("knows a live batch", () => {
    expect(isLive(batch({ status: "running" }))).toBe(true);
    expect(isLive(batch({ status: "queued" }))).toBe(true);
    expect(isLive(batch())).toBe(false);
  });

  it("polls until the batch is done", async () => {
    getBatch
      .mockResolvedValueOnce(batch({ status: "running" }))
      .mockResolvedValueOnce(batch({ status: "done" }));
    const seen: string[] = [];
    watchBatch("b1", new AbortController().signal, (b) => seen.push(b.status));
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS * 3);
    expect(seen).toEqual(["running", "done"]);
    expect(getBatch).toHaveBeenCalledTimes(2);
  });

  it("keeps polling after an error and stops on abort", async () => {
    getBatch
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(batch({ status: "running" }));
    const ctl = new AbortController();
    const seen: string[] = [];
    watchBatch("b1", ctl.signal, (b) => seen.push(b.status));
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
    expect(seen).toEqual(["running"]);
    ctl.abort();
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS * 3);
    expect(getBatch).toHaveBeenCalledTimes(2);
  });
});
