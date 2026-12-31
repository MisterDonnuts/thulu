// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ now: new AbortController() }));
vi.mock("./page", () => ({ pageSignal: () => page.now.signal }));

import { startPoller } from "./reactive";

beforeEach(() => {
  page.now = new AbortController();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("startPoller", () => {
  it("stops with the page, unless it was given another signal", async () => {
    const ofPage = vi.fn(() => Promise.resolve());
    const lasting = vi.fn(() => Promise.resolve());
    const life = new AbortController();
    startPoller({ interval: 1000, fetch: ofPage });
    startPoller({ interval: 1000, fetch: lasting, signal: life.signal });
    await vi.advanceTimersByTimeAsync(1500);
    page.now.abort();
    await vi.advanceTimersByTimeAsync(2000);
    expect(ofPage).toHaveBeenCalledTimes(2);
    expect(lasting).toHaveBeenCalledTimes(4);
    life.abort();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lasting).toHaveBeenCalledTimes(4);
  });

  it("waits longer after a read that failed or answered false, and recovers", async () => {
    const answers: Array<() => Promise<unknown>> = [
      () => Promise.resolve(false),
      () => Promise.reject(new Error("down")),
      () => Promise.resolve(),
    ];
    const fetch = vi.fn(() => (answers.shift() ?? (() => Promise.resolve()))());
    const poller = startPoller({ interval: 1000, fetch });
    const calls = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      return fetch.mock.calls.length;
    };
    expect(await calls(0)).toBe(1);
    expect(await calls(1999)).toBe(1);
    expect(await calls(1)).toBe(2);
    expect(await calls(3999)).toBe(2);
    expect(await calls(1)).toBe(3);
    expect(await calls(1000)).toBe(4);
    poller.stop();
  });
});
