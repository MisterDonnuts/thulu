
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

  last(event) {
    return this.#last.get(event);
  }

  get subscribers() {
    return this.#subs.size;
  }
}

export function busFor(sessionId) {
  let bus = buses.get(sessionId);
  if (!bus) {
    bus = new LiveBus();
    buses.set(sessionId, bus);
  }
  return bus;
}

export function dropBus(sessionId) {
  buses.delete(sessionId);
}

/**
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

export function watchersOf(key) {
  return keyWatchers.get(key)?.size ?? 0;
}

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
