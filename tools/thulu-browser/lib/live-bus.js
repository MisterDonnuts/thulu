// What the live view hears from a session: tool activity, navigations and the take's steps and
// checks. One bus per session id; a stream subscribes to the bus of the session it shows.
// watchKey/notifyKey tell a stream that its key opened or closed a session, so a stream opened
// before the agent's first browser_new_session attaches as soon as there is one.

const buses = new Map();
const keyWatchers = new Map();

class LiveBus {
  #subs = new Set();
  #last = new Map();

  emit(event, data) {
    this.#last.set(event, data);
    for (const fn of [...this.#subs]) {
      try {
        fn(event, data);
      } catch {}
    }
  }

  /** @param {(event: string, data: any) => void} fn @returns {() => void} */
  subscribe(fn) {
    this.#subs.add(fn);
    return () => this.#subs.delete(fn);
  }

  /** The latest data emitted under `event`, or undefined. */
  last(event) {
    return this.#last.get(event);
  }

  get subscribers() {
    return this.#subs.size;
  }
}

/** The session's bus, created on first use. */
export function busFor(sessionId) {
  let bus = buses.get(sessionId);
  if (!bus) {
    bus = new LiveBus();
    buses.set(sessionId, bus);
  }
  return bus;
}

/** Forget a closed session's bus (after its `closed` event went out). */
export function dropBus(sessionId) {
  buses.delete(sessionId);
}

/**
 * Called with (change, sessionId) when `key` opens ("opened") or closes ("closed") a session.
 * @returns {() => void} stop watching
 */
export function watchKey(key, fn) {
  let set = keyWatchers.get(key);
  if (!set) {
    set = new Set();
    keyWatchers.set(key, set);
  }
  set.add(fn);
  return () => {
    set.delete(fn);
    if (!set.size) keyWatchers.delete(key);
  };
}

export function notifyKey(key, change, sessionId) {
  for (const fn of [...(keyWatchers.get(key) ?? [])]) {
    try {
      fn(change, sessionId);
    } catch {}
  }
}

/** How many streams watch `key` right now. */
export function watchersOf(key) {
  return keyWatchers.get(key)?.size ?? 0;
}

/**
 * At most `fps` frames a second to one viewer. A frame inside the interval replaces the pending one
 * and goes out when the interval ends, so the last frame of a burst always arrives.
 */
export class FrameGate {
  #gap;
  #send;
  #last = 0;
  #pending = null;
  #timer = null;

  /** @param {number} fps @param {(frame: any) => void} send */
  constructor(fps, send) {
    this.#gap = 1000 / Math.max(0.1, fps);
    this.#send = send;
  }

  push(frame) {
    const now = Date.now();
    if (!this.#timer && now - this.#last >= this.#gap) {
      this.#last = now;
      this.#send(frame);
      return;
    }
    this.#pending = frame;
    if (!this.#timer) {
      this.#timer = setTimeout(() => this.#flush(), Math.max(0, this.#gap - (now - this.#last)));
    }
  }

  #flush() {
    this.#timer = null;
    if (this.#pending === null) return;
    const frame = this.#pending;
    this.#pending = null;
    this.#last = Date.now();
    this.#send(frame);
  }

  stop() {
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#pending = null;
  }
}
