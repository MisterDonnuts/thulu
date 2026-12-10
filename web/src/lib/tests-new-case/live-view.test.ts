// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveView } from "./live-view";

class ES {
  static readonly CLOSED = 2;
  static last: ES | null = null;
  readyState = 0;
  listeners = new Map<string, Array<(e: { data: string }) => void>>();
  constructor(public url: string) {
    ES.last = this;
  }
  addEventListener(name: string, fn: (e: { data: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
  }
  emit(name: string, data: unknown) {
    const raw = typeof data === "string" ? data : JSON.stringify(data);
    for (const fn of this.listeners.get(name) ?? []) fn({ data: raw });
  }
  close() {
    this.readyState = ES.CLOSED;
  }
}

let root: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("EventSource", ES);
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const msg = () => root.querySelector<HTMLElement>('[data-live="msg"]') as HTMLElement;
const screen = () => root.querySelector<HTMLElement>('[data-live="screen"]') as HTMLElement;
const shown = (el: HTMLElement) => !el.hidden;

function opened(running: boolean): { view: LiveView; es: ES } {
  const view = new LiveView(root, "c1", { onEvent: () => undefined });
  view.setRunning(running);
  view.open();
  return { view, es: ES.last as ES };
}

describe("LiveView", () => {
  it("says the browser is opening only while the agent's turn runs", () => {
    const { view, es } = opened(true);
    es.emit("session", { state: "waiting" });
    expect(msg().textContent).toBe("Opening the browser…");
    // The turn ended and the browser's session ran out: nothing is opening a browser.
    view.setRunning(false);
    expect(msg().textContent).toBe(
      "The agent is not running right now. The browser shows up when it starts working.",
    );
    expect(shown(screen())).toBe(false);
    view.destroy();
  });

  it("keeps the last screen once the session goes idle, the turn ends or the case is saved", () => {
    const { view, es } = opened(true);
    es.emit("session", { state: "attached", url: "https://example.org/" });
    es.emit("frame", "AAAA");
    expect(shown(screen())).toBe(true);
    view.setRunning(false);
    es.emit("session", { state: "waiting" });
    expect(shown(screen())).toBe(true);
    expect(shown(msg())).toBe(false);
    view.rest("This recording is over: the agent no longer has a browser open.");
    expect(shown(screen())).toBe(true);
    expect(root.querySelector<HTMLImageElement>('[data-live="img"]')?.src).toBe(
      "data:image/jpeg;base64,AAAA",
    );
    view.destroy();
  });

  it("says the recording is over when it never showed a screen", () => {
    const view = new LiveView(root, "c1", { onEvent: () => undefined });
    view.rest("This recording is over: the agent no longer has a browser open.");
    expect(msg().textContent).toBe(
      "This recording is over: the agent no longer has a browser open.",
    );
    expect(shown(screen())).toBe(false);
    view.destroy();
  });

  it("shows the replay's poster for a recording reopened without a frame, until one comes", () => {
    const view = new LiveView(root, "c1", { onEvent: () => undefined });
    view.rest("This recording is over: the agent no longer has a browser open.");
    view.showPoster("/evidence/artifacts/p1");
    const img = root.querySelector<HTMLImageElement>('[data-live="img"]') as HTMLImageElement;
    expect(shown(screen())).toBe(true);
    expect(shown(msg())).toBe(false);
    expect(img.src).toContain("/evidence/artifacts/p1");
    // A poster that does not load gives the line back.
    img.dispatchEvent(new Event("error"));
    expect(shown(screen())).toBe(false);
    expect(shown(msg())).toBe(true);
    view.destroy();
  });

  it("keeps a frame drawn this visit over the poster", () => {
    const { view, es } = opened(true);
    es.emit("session", { state: "attached" });
    es.emit("frame", "AAAA");
    view.showPoster("/evidence/artifacts/p1");
    expect(root.querySelector<HTMLImageElement>('[data-live="img"]')?.src).toBe(
      "data:image/jpeg;base64,AAAA",
    );
    view.destroy();
  });
});
