// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { onePlace, paintLoadFailure, type View } from "./one-place";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

function setup() {
  const page = new AbortController();
  const place = onePlace(page.signal);
  const painted: string[] = [];
  const view = (name: string, load: () => Promise<string>): View<string> => ({
    load,
    loading: () => painted.push(`${name}: loading`),
    show: (data) => void painted.push(`${name}: ${data}`),
    failed: (e) => painted.push(`${name}: failed ${e.message}`),
  });
  return { page, place, painted, view };
}

describe("onePlace", () => {
  it("takes away the first thing at once, and never paints its late answer", async () => {
    const { place, painted, view } = setup();
    const slow = deferred<string>();
    const first = place.open(view("dev", () => slow.promise));
    const second = place.open(view("qa", () => Promise.resolve("form")));
    expect(painted).toEqual(["dev: loading", "qa: loading"]);
    expect(await second).toBe(true);
    slow.resolve("form");
    expect(await first).toBe(false);
    expect(painted).toEqual(["dev: loading", "qa: loading", "qa: form"]);
  });

  it("says that the one asked for failed, and stays quiet about an older one", async () => {
    const { place, painted, view } = setup();
    const slow = deferred<string>();
    const first = place.open(view("dev", () => slow.promise));
    await place.open(view("qa", () => Promise.reject(new Error("500"))));
    slow.reject(new Error("aborted"));
    expect(await first).toBe(false);
    expect(painted).toEqual(["dev: loading", "qa: loading", "qa: failed 500"]);
  });

  it("tries again on request", async () => {
    const { place } = setup();
    const load = vi.fn<() => Promise<string>>();
    load.mockRejectedValueOnce(new Error("500")).mockResolvedValueOnce("text");
    const shown = deferred<string>();
    let again: () => void = () => undefined;
    await place.open({
      load,
      show: (data) => shown.resolve(data),
      failed: (_, retry) => (again = retry),
    });
    again();
    expect(await shown.promise).toBe("text");
  });

  it("paints nothing once the page was left", async () => {
    const { page, place, painted, view } = setup();
    const slow = deferred<string>();
    const opening = place.open(view("dev", () => slow.promise));
    page.abort();
    slow.resolve("form");
    expect(await opening).toBe(false);
    expect(painted).toEqual(["dev: loading"]);
  });

  it("lets an action know that its thing is no longer there", async () => {
    const { place, view } = setup();
    await place.open(view("dev", () => Promise.resolve("form")));
    const mine = place.turn();
    expect(mine.stale()).toBe(false);
    place.clear();
    expect(mine.stale()).toBe(true);
    expect(place.turn().stale()).toBe(false);
  });
});

describe("paintLoadFailure", () => {
  it("says the error as text and wires both ways out", () => {
    const host = document.createElement("div");
    const retry = vi.fn();
    const back = vi.fn();
    paintLoadFailure(host, {
      title: "It did not load",
      error: new Error("<b>timeout</b>"),
      retry,
      back: { label: "Back", run: back },
    });
    expect(host.querySelector("b")).toBeNull();
    expect(host.textContent).toContain("<b>timeout</b>");
    host.querySelectorAll("button").forEach((b) => b.click());
    expect([retry.mock.calls.length, back.mock.calls.length]).toEqual([1, 1]);
  });
});
