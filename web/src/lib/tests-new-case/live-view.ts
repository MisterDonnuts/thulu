import { t } from "../../i18n";
import {
  browserFilmEl,
  browserFrameHTML,
  browserParts,
  browserPicksHTML,
  browserPlayHTML,
  placeOnBrowser,
  setBrowserHand,
  setBrowserPointing,
  type BrowserHand,
  type BrowserParts,
} from "../ui/browser-frame";
import { liveURL, replayLiveURL } from "./api";
import type { Box, Choice } from "./drive-feed";

const FORWARD = [
  "snapshot",
  "take",
  "step",
  "step_start",
  "step_failed",
  "step_dropped",
  "check",
  "activity",
  "drive",
  "film",
  "film_step",
  "film_result",
  "film_waiting",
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

const RETRYABLE = new Set(["not_running", "key_lost", "busy", "unreachable", "open_failed"]);

export function unavailableText(code: string): string {
  const key = UNAVAILABLE_KEYS[code] ?? UNAVAILABLE_KEYS.unreachable;
  return t(key);
}

const CURSOR_MS = 1200;

type State = "connecting" | "waiting" | "attached" | "closed" | "unavailable" | "off";

export interface LiveViewHooks {
  onEvent(event: string, data: unknown): void;
  onPoint?(at: { x: number; y: number }): void;
  onPick?(id: string): void;
  onAim?(x: number, y: number): void;
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export class LiveView {
  private es: EventSource | null = null;
  private replay: EventSource | null = null;
  private replayBatch = "";
  private replayFrames = false;
  private state: State = "connecting";
  private code = "";
  private viewport = { width: 0, height: 0 };
  private cursorTimer = 0;
  private gotFrame = false;
  private hasFrame = false;
  private poster = false;
  private running = false;
  private offText = "";
  private readonly at: BrowserParts;
  private pointing = false;
  private video: HTMLVideoElement | null = null;

  constructor(
    root: HTMLElement,
    private readonly chatId: string,
    private readonly hooks: LiveViewHooks,
  ) {
    root.innerHTML = browserFrameHTML({ label: t("tests.new.live.screen") });
    this.at = browserParts(root);
    this.at.screen.addEventListener("click", (e) => this.onClick(e));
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
    es.addEventListener("frame", (e) => {
      if (!this.replayFrames) this.onFrame((e as MessageEvent<string>).data);
    });
    es.addEventListener("nav", (e) => {
      if (!this.replayFrames) this.onNav(parse((e as MessageEvent<string>).data));
    });
    es.addEventListener("viewport", (e) => {
      const d = parse((e as MessageEvent<string>).data) as {
        width?: number;
        height?: number;
      } | null;
      if (d?.width && d.height) this.setViewport({ width: d.width, height: d.height });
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
    es.addEventListener("error", () => {
      if (es.readyState === EventSource.CLOSED && this.es === es) this.fail("open_failed");
    });
  }

  openReplay(batchId: string): void {
    if (this.replay && this.replayBatch === batchId && this.replay.readyState !== 2) return;
    this.closeReplay();
    this.replayBatch = batchId;
    const es = new EventSource(replayLiveURL(batchId), { withCredentials: true });
    this.replay = es;
    es.addEventListener("frame", (e) => {
      this.replayFrames = true;
      this.at.cursor.setAttribute("hidden", "");
      this.onFrame((e as MessageEvent<string>).data);
    });
    es.addEventListener("nav", (e) => this.onNav(parse((e as MessageEvent<string>).data)));
    for (const name of ["film", "film_step", "film_result", "film_waiting"] as const) {
      es.addEventListener(name, (e) =>
        this.hooks.onEvent(name, parse((e as MessageEvent<string>).data)),
      );
    }
  }

  closeReplay(): void {
    this.replay?.close();
    this.replay = null;
    this.replayBatch = "";
    this.replayFrames = false;
  }

  close(): void {
    this.es?.close();
    this.es = null;
  }

  rest(text: string): void {
    this.close();
    this.closeReplay();
    this.state = "off";
    this.offText = text;
    this.paint();
  }

  showPoster(url: string): void {
    if (this.hasFrame || !url) return;
    this.poster = true;
    this.hasFrame = true;
    this.at.img.addEventListener(
      "error",
      () => {
        if (!this.poster) return;
        this.poster = false;
        this.hasFrame = false;
        this.paint();
      },
      { once: true },
    );
    this.at.img.src = url;
    this.paint();
  }

  setRunning(running: boolean): void {
    if (this.running === running) return;
    this.running = running;
    this.paint();
  }

  destroy(): void {
    this.close();
    this.closeReplay();
    window.clearTimeout(this.cursorTimer);
  }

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
      if (s.viewport) this.setViewport(s.viewport);
      if (s.url) this.at.url.textContent = s.url;
    }
    if (s.state !== "attached") this.gotFrame = false;
    this.paint();
  }

  private onFrame(data: string): void {
    if (!data) return;
    this.poster = false;
    this.at.img.src = `data:image/jpeg;base64,${data}`;
    if (!this.gotFrame || !this.hasFrame) {
      this.gotFrame = true;
      this.hasFrame = true;
      this.paint();
    }
  }

  private onNav(d: unknown): void {
    const url = (d as { url?: string } | null)?.url;
    if (url) this.at.url.textContent = url;
  }

  private onActivity(d: unknown): void {
    const a = (d ?? {}) as { state?: string; box?: Box; url?: string };
    if (a.url) this.at.url.textContent = a.url;
    if (a.state !== "start" || !a.box || !this.viewport.width) return;
    const mid = { x: a.box.x + a.box.width / 2, y: a.box.y + a.box.height / 2 };
    placeOnBrowser(this.at.cursor, { ...mid, width: 0, height: 0 }, this.viewport);
    this.at.cursor.removeAttribute("hidden");
    this.at.cursor.removeAttribute("data-still");
    this.hooks.onAim?.(mid.x / this.viewport.width, mid.y / this.viewport.height);
    window.clearTimeout(this.cursorTimer);
    this.cursorTimer = window.setTimeout(
      () => this.at.cursor.setAttribute("data-still", ""),
      CURSOR_MS,
    );
  }

  private setViewport(v: { width: number; height: number }): void {
    this.viewport = v;
    const work = this.at.frame.closest<HTMLElement>(".tnc-work") ?? this.at.frame;
    if (v.width && v.height) work.style.setProperty("--browser-ratio", String(v.width / v.height));
  }

  drawChoices(choices: readonly Choice[]): void {
    this.at.picks.innerHTML = browserPicksHTML(
      choices.map((c, i) => ({
        label: t("tests.new.live.pick", { n: i + 1, name: c.name }),
        box: c.box,
        attrs: { "data-pick": c.id },
      })),
      this.viewport,
    );
  }

  setPointing(on: boolean): void {
    this.pointing = on;
    setBrowserPointing(this.at.screen, on);
  }

  setHand(hand: BrowserHand): void {
    setBrowserHand(this.at.frame, hand);
  }

  ring(box: Box | null): void {
    this.at.ring.hidden = !box;
    if (box) placeOnBrowser(this.at.ring, box, this.viewport);
  }

  peek(src: string): void {
    this.at.peek.hidden = !src;
    if (src) this.at.peek.src = src;
    else this.at.peek.removeAttribute("src");
  }

  watching(): boolean {
    return this.state === "attached" && this.gotFrame;
  }

  picture(): string {
    return this.gotFrame ? this.at.img.src : "";
  }

  offerVideo(url: string): void {
    const old = this.at.screen.querySelector<HTMLElement>("[data-film]");
    if (old?.dataset.film === url) return;
    old?.remove();
    this.stopVideo();
    if (!url) return;
    this.at.screen.insertAdjacentHTML(
      "beforeend",
      browserPlayHTML({ label: t("tests.new.live.watch"), attrs: { "data-film": url } }),
    );
  }

  private playVideo(url: string): void {
    const v = browserFilmEl(url);
    v.addEventListener("ended", () => this.stopVideo());
    this.video = v;
    this.at.screen.append(v);
    v.focus();
  }

  stopVideo(): void {
    this.video?.remove();
    this.video = null;
  }

  private onClick(e: MouseEvent): void {
    const el = e.target as HTMLElement;
    const pick = el.closest<HTMLElement>("[data-pick]");
    if (pick) {
      this.hooks.onPick?.(pick.dataset.pick ?? "");
      return;
    }
    const film = el.closest<HTMLElement>("[data-film]");
    if (film) {
      this.playVideo(film.dataset.film ?? "");
      return;
    }
    if (!this.pointing || !this.viewport.width) return;
    const r = this.at.img.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.hooks.onPoint?.({
      x: ((e.clientX - r.left) / r.width) * this.viewport.width,
      y: ((e.clientY - r.top) / r.height) * this.viewport.height,
    });
  }

  private paint(): void {
    const live = this.state === "attached" && this.gotFrame;
    const showing = live || this.hasFrame;
    this.at.screen.hidden = !showing;
    let text = "";
    if (this.state === "off") text = this.offText;
    else if (this.state === "unavailable") text = unavailableText(this.code);
    else if (this.state === "waiting")
      text = this.running ? t("tests.new.live.waiting") : unavailableText("not_running");
    else if (this.state === "closed") text = t("tests.new.live.closed");
    else if (!showing) text = t("tests.new.live.connecting");
    this.at.message.textContent = text;
    this.at.message.hidden = showing;
    if (!live) this.at.cursor.setAttribute("hidden", "");
  }
}
