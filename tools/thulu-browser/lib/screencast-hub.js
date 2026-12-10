// One CDP screencast per page, shared by the take's camera (evidence/capture.js) and the people
// watching the live view. Chromium allows a single screencast per page: a second start would
// replace the first's callback, so every consumer subscribes here instead.
// Settings follow the most demanding subscriber (highest quality, largest width); a change restarts
// the screencast. The last unsubscribe stops it, so nobody watching means no screencast.

const hubs = new WeakMap();
let running = 0;

/** How many screencasts run right now, across pages (GET /health reports it). */
export function runningScreencasts() {
  return running;
}

class ScreencastHub {
  #page;
  #subs = new Set();
  #running = null;
  #queue = Promise.resolve();
  #latest = null;

  constructor(page) {
    this.#page = page;
  }

  get subscribers() {
    return this.#subs.size;
  }

  /** The last frame the screencast sent (kept after it stops), or null. */
  get latest() {
    return this.#latest;
  }

  /**
   * @param {{ quality?: number, maxWidth?: number | null, onFrame: (f: { data: Buffer, timestamp: number,
   *   viewportWidth?: number, viewportHeight?: number }) => void }} sub
   *   maxWidth null = the viewport's width
   * @returns {Promise<() => Promise<void>>} unsubscribe
   */
  async subscribe(sub) {
    const entry = { quality: sub.quality ?? 80, maxWidth: sub.maxWidth ?? null, onFrame: sub.onFrame };
    this.#subs.add(entry);
    try {
      await this.#reconcile();
    } catch (err) {
      this.#subs.delete(entry);
      throw err;
    }
    let done = false;
    return async () => {
      if (done) return;
      done = true;
      this.#subs.delete(entry);
      await this.#reconcile();
    };
  }

  #wanted() {
    if (!this.#subs.size) return null;
    const vp = this.#page.viewportSize() || { width: 1440, height: 900 };
    let quality = 0;
    let width = 0;
    for (const s of this.#subs) {
      quality = Math.max(quality, s.quality);
      width = Math.max(width, s.maxWidth === null ? vp.width : Math.min(s.maxWidth, vp.width));
    }
    const scale = width / vp.width;
    return { quality, size: { width: Math.round(vp.width * scale), height: Math.round(vp.height * scale) } };
  }

  // Serialized: two subscribes racing must not start two screencasts.
  #reconcile() {
    const run = this.#queue.then(() => this.#apply());
    this.#queue = run.catch(() => {});
    return run;
  }

  async #apply() {
    const want = this.#wanted();
    const same = (a, b) => a && b && a.quality === b.quality && a.size.width === b.size.width && a.size.height === b.size.height;
    if (same(want, this.#running)) return;
    if (this.#running) {
      this.#running = null;
      running -= 1;
      await this.#page.screencast.stop().catch(() => {});
    }
    if (!want) return;
    await this.#page.screencast.start({
      size: want.size,
      quality: want.quality,
      onFrame: (frame) => {
        this.#latest = frame;
        for (const s of [...this.#subs]) {
          try {
            s.onFrame(frame);
          } catch {}
        }
      },
    });
    this.#running = want;
    running += 1;
  }
}

/** The page's hub, created on first use. */
export function hubFor(page) {
  let hub = hubs.get(page);
  if (!hub) {
    hub = new ScreencastHub(page);
    hubs.set(page, hub);
  }
  return hub;
}
