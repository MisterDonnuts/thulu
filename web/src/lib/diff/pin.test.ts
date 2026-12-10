// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { followTarget, leadIn } from "./pin";

// jsdom has no ResizeObserver: this one lets the test say when the watched element resized.
class FakeRO {
  static last: FakeRO | null = null;
  observed: Element[] = [];
  disconnected = false;
  constructor(private readonly cb: ResizeObserverCallback) {
    FakeRO.last = this;
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    this.disconnected = true;
  }
  fire() {
    this.cb([], this);
  }
}

function setup() {
  const scroller = document.createElement("div");
  const files = document.createElement("div");
  const target = document.createElement("article");
  const scrolls: ScrollIntoViewOptions[] = [];
  target.scrollIntoView = (o?: boolean | ScrollIntoViewOptions) => {
    scrolls.push(o as ScrollIntoViewOptions);
  };
  files.append(target);
  scroller.append(files);
  document.body.append(scroller);
  return { scroller, files, target, scrolls };
}

describe("followTarget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeRO);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  // A smooth re-aim restarts its animation on every resize: a far jump took about 4 s to settle.
  it("aims at the target again, instantly, each time the cards above it change height", () => {
    const { scroller, files, target, scrolls } = setup();
    followTarget({ scroller, watched: files, target: () => target });
    expect(FakeRO.last?.observed).toEqual([files]);
    FakeRO.last?.fire();
    FakeRO.last?.fire();
    expect(scrolls).toEqual([
      { block: "start", behavior: "auto" },
      { block: "start", behavior: "auto" },
    ]);
  });

  it("lets go once the layout is still, and calls onStop once", () => {
    const { scroller, files, target, scrolls } = setup();
    const onStop = vi.fn();
    followTarget({ scroller, watched: files, target: () => target, onStop });
    vi.advanceTimersByTime(1000);
    FakeRO.last?.fire();
    vi.advanceTimersByTime(1000);
    expect(onStop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(FakeRO.last?.disconnected).toBe(true);
    FakeRO.last?.fire();
    expect(scrolls).toHaveLength(1);
  });

  it("lets go when the person scrolls on their own", () => {
    const { scroller, files, target, scrolls } = setup();
    const onStop = vi.fn();
    followTarget({ scroller, watched: files, target: () => target, onStop });
    scroller.dispatchEvent(new Event("wheel"));
    expect(onStop).toHaveBeenCalledTimes(1);
    FakeRO.last?.fire();
    expect(scrolls).toHaveLength(0);
  });

  it("lets go when the target is gone or the cap ran out", () => {
    const { scroller, files, target, scrolls } = setup();
    let t = 0;
    const onStop = vi.fn();
    followTarget({
      scroller,
      watched: files,
      target: () => target,
      onStop,
      now: () => t,
      maxMs: 100,
    });
    t = 101;
    FakeRO.last?.fire();
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(scrolls).toHaveLength(0);

    const gone = vi.fn();
    followTarget({ scroller, watched: files, target: () => null, onStop: gone });
    FakeRO.last?.fire();
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it("does nothing without ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { scroller, files, target } = setup();
    const onStop = vi.fn();
    const pin = followTarget({
      scroller,
      watched: files,
      target: () => target,
      onStop,
    });
    pin.stop();
    expect(onStop).not.toHaveBeenCalled();
  });
});

describe("leadIn", () => {
  it("leaves a far target one screen away, so only the last screen glides", () => {
    expect(leadIn(40_000, 800)).toBe(39_200);
    expect(leadIn(-5_000, 800)).toBe(-4_200);
  });

  it("does nothing when the target is within a screen", () => {
    expect(leadIn(800, 800)).toBe(0);
    expect(leadIn(-300, 800)).toBe(0);
    expect(leadIn(0, 800)).toBe(0);
  });
});
