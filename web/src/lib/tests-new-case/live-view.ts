// The agent's browser, live and read-only: JPEG frames from GET /chats/{id}/browser/live drawn on
// one <img>, the page URL above it and a dot where the agent acts outside a take.

import { t } from "../../i18n";
import { esc } from "../ui/dom";
import { liveURL } from "./api";

// Events the case panel and the bar read; everything else stays in here.
const FORWARD = [
  "snapshot",
  "take",
  "step",
  "step_start",
  "step_failed",
  "step_dropped",
  "check",
  "activity",
] as const;

const UNAVAILABLE_KEYS: Record<string, string> = {
  not_running: "tests.new.live.unavailable.not_running",
  key_lost: "tests.new.live.unavailable.key_lost",
  no_shared_browser: "tests.new.live.unavailable.no_shared_browser",
  per_run_docker: "tests.new.live.unavailable.per_run_docker",
  old_image: "tests.new.live.unavailable.old_image",
  old_browser: "tests.new.live.unavailable.old_browser",
  no_browser: "tests.new.live.unavailable.no_browser",
  refused: "tests.new.live.unavailable.refused",
  busy: "tests.new.live.unavailable.busy",
  unreachable: "tests.new.live.unavailable.unreachable",
  open_failed: "tests.new.live.open_failed",
};

// Codes that can clear up on their own: the next turn, a viewer leaving, or a daemon that was
// restarting when the stream opened.
const RETRYABLE = new Set(["not_running", "key_lost", "busy", "unreachable", "open_failed"]);

export function unavailableText(code: string): string {
  const key = UNAVAILABLE_KEYS[code] ?? UNAVAILABLE_KEYS.unreachable;
  return t(key);
}

const CURSOR_MS = 1200;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

// "off": nothing to watch (a saved recording); the view never opens a stream on its own.
type State = "connecting" | "waiting" | "attached" | "closed" | "unavailable" | "off";

export interface LiveViewHooks {
  onEvent(event: string, data: unknown): void;
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function liveViewHTML(): string {
  return (
    `<div class="tnc-vp-in">` +
    `<div class="tnc-vp-url" data-live="url"></div>` +
    `<div class="tnc-screen" data-live="screen" hidden>` +
    `<img data-live="img" alt="${esc(t("tests.new.live.screen"))}">` +
    `<span class="tnc-cur" data-live="cur" hidden></span></div>` +
    `<p class="tnc-vp-msg" data-live="msg" role="status"></p>` +
    `</div>`
  );
}

export class LiveView {
  private es: EventSource | null = null;
  private state: State = "connecting";
  private code = "";
  private viewport = { width: 0, height: 0 };
  private cursorTimer = 0;
  private gotFrame = false;
  // A frame was drawn at some point: the last screen stays up when the browser goes away.
  private hasFrame = false;
  // The picture on screen is the replay's poster, not a frame from the agent's browser.
  private poster = false;
  // The agent's turn runs: only then is a browser on its way.
  private running = false;
  private offText = "";
  private readonly img: HTMLImageElement;
  private readonly screen: HTMLElement;
  private readonly url: HTMLElement;
  private readonly cur: HTMLElement;
  private readonly msg: HTMLElement;

  constructor(
    root: HTMLElement,
    private readonly chatId: string,
    private readonly hooks: LiveViewHooks,
  ) {
    root.innerHTML = liveViewHTML();
    const q = <T extends HTMLElement>(k: string) => root.querySelector(`[data-live="${k}"]`) as T;
    this.img = q<HTMLImageElement>("img");
    this.screen = q("screen");
    this.url = q("url");
    this.cur = q("cur");
    this.msg = q("msg");
    this.paint();
  }

  open(): void {
    this.close();
    this.state = "connecting";
    this.code = "";
    this.paint();
    const es = new EventSource(liveURL(this.chatId), { withCredentials: true });
    this.es = es;
    es.addEventListener("session", (e) => this.onSession(parse((e as MessageEvent<string>).data)));
    es.addEventListener("frame", (e) => this.onFrame((e as MessageEvent<string>).data));
    es.addEventListener("nav", (e) => this.onNav(parse((e as MessageEvent<string>).data)));
    es.addEventListener("viewport", (e) => {
      const d = parse((e as MessageEvent<string>).data) as {
        width?: number;
        height?: number;
      } | null;
      if (d?.width && d.height) this.viewport = { width: d.width, height: d.height };
    });
    es.addEventListener("unavailable", (e) => {
      const d = parse((e as MessageEvent<string>).data) as { code?: string } | null;
      this.fail(d?.code ?? "unreachable");
    });
    for (const name of FORWARD) {
      es.addEventListener(name, (e) => {
        const data = parse((e as MessageEvent<string>).data);
        if (name === "activity") this.onActivity(data);
        this.hooks.onEvent(name, data);
      });
    }
    // A refused open (an error answer instead of the stream: 404, 403) closes the source for
    // good; a dropped stream retries on its own and stays CONNECTING.
    es.addEventListener("error", () => {
      if (es.readyState === EventSource.CLOSED && this.es === es) this.fail("open_failed");
    });
  }

  close(): void {
    this.es?.close();
    this.es = null;
  }

  // No stream, only a line in its place; needsReopen() stays false until open() is called.
  rest(text: string): void {
    this.close();
    this.state = "off";
    this.offText = text;
    this.paint();
  }

  // With no frame this visit (a reload, a later visit to a saved recording), the replay's poster
  // stands in for the case's last screen. A frame that comes later replaces it; a poster that does
  // not load leaves the line in its place.
  showPoster(url: string): void {
    if (this.hasFrame || !url) return;
    this.poster = true;
    this.hasFrame = true;
    this.img.addEventListener(
      "error",
      () => {
        if (!this.poster) return;
        this.poster = false;
        this.hasFrame = false;
        this.paint();
      },
      { once: true },
    );
    this.img.src = url;
    this.paint();
  }

  // Whether the agent's turn runs. Without a turn nothing opens a browser: a session the browser
  // still reports as waiting (its idle time ran out) does not mean one is opening.
  setRunning(running: boolean): void {
    if (this.running === running) return;
    this.running = running;
    this.paint();
  }

  destroy(): void {
    this.close();
    window.clearTimeout(this.cursorTimer);
  }

  // No open stream, or one the server refused for a reason that may clear up.
  needsReopen(): boolean {
    if (!this.es || this.es.readyState === EventSource.CLOSED) {
      if (this.state === "off") return false;
      return this.state !== "unavailable" || RETRYABLE.has(this.code);
    }
    return false;
  }

  private fail(code: string): void {
    this.close();
    this.state = "unavailable";
    this.code = code;
    this.paint();
  }

  private onSession(d: unknown): void {
    const s = (d ?? {}) as {
      state?: string;
      url?: string;
      viewport?: { width: number; height: number };
    };
    if (s.state === "waiting") this.state = "waiting";
    else if (s.state === "closed") this.state = "closed";
    else if (s.state === "attached") {
      this.state = "attached";
      if (s.viewport) this.viewport = s.viewport;
      if (s.url) this.url.textContent = s.url;
    }
    if (s.state !== "attached") this.gotFrame = false;
    this.paint();
  }

  private onFrame(data: string): void {
    if (!data) return;
    this.poster = false;
    this.img.src = `data:image/jpeg;base64,${data}`;
    if (!this.gotFrame || !this.hasFrame) {
      this.gotFrame = true;
      this.hasFrame = true;
      this.paint();
    }
  }

  private onNav(d: unknown): void {
    const url = (d as { url?: string } | null)?.url;
    if (url) this.url.textContent = url;
  }

  private onActivity(d: unknown): void {
    const a = (d ?? {}) as { state?: string; box?: Box; url?: string };
    if (a.url) this.url.textContent = a.url;
    if (a.state !== "start" || !a.box) return;
    const scale = this.viewport.width ? this.img.clientWidth / this.viewport.width : 0;
    if (!scale) return;
    const left = this.img.offsetLeft + (a.box.x + a.box.width / 2) * scale;
    const top = this.img.offsetTop + (a.box.y + a.box.height / 2) * scale;
    this.cur.style.left = `${left}px`;
    this.cur.style.top = `${top}px`;
    this.cur.hidden = false;
    this.cur.classList.remove("tnc-cur-out");
    window.clearTimeout(this.cursorTimer);
    this.cursorTimer = window.setTimeout(() => this.cur.classList.add("tnc-cur-out"), CURSOR_MS);
  }

  // The live screen while frames come; once one came, the last screen stays up when the browser
  // goes (an idle session, a closed one, a turn that ended, a saved case), as the case's last
  // picture. With no frame yet, a line says what is going on, and "opening" only while a turn runs.
  private paint(): void {
    const live = this.state === "attached" && this.gotFrame;
    const showing = live || this.hasFrame;
    this.screen.hidden = !showing;
    this.url.hidden = !showing || !this.url.textContent;
    let text = "";
    if (this.state === "off") text = this.offText;
    else if (this.state === "unavailable") text = unavailableText(this.code);
    else if (this.state === "waiting")
      text = this.running ? t("tests.new.live.waiting") : unavailableText("not_running");
    else if (this.state === "closed") text = t("tests.new.live.closed");
    else if (!showing) text = t("tests.new.live.connecting");
    this.msg.textContent = text;
    this.msg.hidden = showing;
    if (!live) this.cur.hidden = true;
  }
}
