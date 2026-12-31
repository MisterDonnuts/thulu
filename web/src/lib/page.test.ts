// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("astro:transitions/client", () => ({ navigate: vi.fn(() => Promise.resolve()) }));

function openPage(index: number, url: string): void {
  // eslint-disable-next-line no-restricted-syntax -- sets the page up
  history.replaceState({ index, scrollX: 0, scrollY: 0 }, "", url);
}

function routerHashLink(hash: string): void {
  history.pushState({ index: 1, scrollX: 0, scrollY: 0 }, "", hash);
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
}

describe("hash bridge", () => {
  it("reopens the hash a page dropped with replaceURL", async () => {
    openPage(0, "/tests/#case=EV-2");
    const { replaceURL } = await import("./page");
    const seen: string[] = [];
    window.addEventListener("hashchange", () => seen.push(window.location.hash));

    replaceURL("/tests/");
    routerHashLink("#case=EV-2");

    expect(seen).toEqual(["#case=EV-2"]);
  });

  it("stays quiet when the link points at the hash already showing", async () => {
    const { replaceURL } = await import("./page");
    replaceURL("/tests/#case=EV-3");
    const seen: string[] = [];
    window.addEventListener("hashchange", () => seen.push(window.location.hash));

    routerHashLink("#case=EV-3");

    expect(seen).toEqual([]);
  });
});

describe("hashchange", () => {
  it("does not reach the page on screen when the address is already another page's", async () => {
    const { replaceURL, shownURL } = await import("./page");
    replaceURL("/settings/#api");
    const seen: string[] = [];
    window.addEventListener("hashchange", () => seen.push(window.location.href));
    const heard = () => window.dispatchEvent(new HashChangeEvent("hashchange"));

    history.pushState(history.state, "", "/project/?id=1#settings");
    heard();
    expect(seen).toEqual([]);
    expect(shownURL()).toContain("/settings/#api");

    replaceURL("/settings/#llm");
    heard();
    expect(seen).toHaveLength(1);
  });
});

describe("latest", () => {
  it("cancels the turn before and tells it apart", async () => {
    const { latest } = await import("./page");
    const page = new AbortController();
    const next = latest(page.signal);
    const a = next();
    const b = next();
    expect([a.stale(), a.signal.aborted, b.stale()]).toEqual([true, true, false]);
    page.abort();
    expect(b.stale()).toBe(true);
    expect(next().stale()).toBe(true);
  });
});

describe("pushURL", () => {
  const back = () =>
    new Promise<void>((done) => {
      window.addEventListener("popstate", () => done(), { once: true });
      history.back();
    });

  it("goes back to the thing before without the router, and tells the page", async () => {
    openPage(4, "/agents/?agent=dev#settings");
    const { pushURL, replaceURL, shownURL } = await import("./page");
    replaceURL("/agents/?agent=dev#settings");
    const router: string[] = [];
    window.addEventListener("popstate", (ev) => {
      if (ev.state !== null) router.push(window.location.search);
    });

    pushURL("/agents/?agent=qa#settings");
    expect(shownURL()).toContain("agent=qa");
    await back();

    expect(window.location.search).toBe("?agent=dev");
    expect(shownURL()).toContain("agent=dev");
    expect(router).toEqual([]);
  });

  it("stays on the page while its text is unsaved, and goes on once that is agreed to", async () => {
    const { holdBack, pushURL, replaceURL, shownURL } = await import("./page");
    history.pushState({ index: 10, scrollX: 0, scrollY: 0 }, "", "/project/?id=1#settings");
    history.pushState({ index: 11, scrollX: 0, scrollY: 0 }, "", "/agents/?agent=dev");
    replaceURL("/agents/?agent=dev");
    pushURL("/agents/?agent=qa");
    const page = new AbortController();
    const answers: Array<(ok: boolean) => void> = [];
    let dirty = true;
    holdBack(
      () => dirty,
      () => new Promise((done) => answers.push(done)),
      page.signal,
    );
    const router: string[] = [];
    const heard: string[] = [];
    window.addEventListener("popstate", (ev) => {
      if (ev.state !== null) router.push(window.location.pathname);
      else heard.push(window.location.search);
    });

    history.go(-2);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    expect([window.location.search, shownURL(), router, heard]).toEqual([
      "?agent=qa",
      window.location.href,
      [],
      [],
    ]);
    answers[0](false);

    history.go(-2);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](true);
    await vi.waitFor(() => expect(router).toEqual(["/project/"]));
    expect(window.location.hash).toBe("#settings");

    dirty = false;
    page.abort();
  });

  it("keeps a router that heard the move first from loading a page over this one", async () => {
    const { holdBack, pushURL, replaceURL } = await import("./page");
    history.pushState({ index: 20, scrollX: 0, scrollY: 0 }, "", "/tasks/");
    history.pushState({ index: 21, scrollX: 0, scrollY: 0 }, "", "/skills/?skill=a");
    replaceURL("/skills/?skill=a");
    pushURL("/skills/?skill=b");
    let dirty = false;
    const page = new AbortController();
    holdBack(
      () => dirty,
      () => Promise.resolve(false),
      page.signal,
    );
    const load = () => Promise.resolve();
    const loads = () => {
      const e = Object.assign(new Event("astro:before-preparation", { cancelable: true }), {
        navigationType: "traverse",
        signal: page.signal,
        loader: load,
      });
      document.dispatchEvent(e);
      return e.loader === load && !e.defaultPrevented;
    };
    history.pushState({ index: 21, scrollX: 0, scrollY: 0 }, "", "/skills/?skill=c");
    expect(loads()).toBe(false);
    dirty = true;
    history.pushState({ index: 20, scrollX: 0, scrollY: 0 }, "", "/tasks/");
    expect(loads()).toBe(false);
    dirty = false;
    expect(loads()).toBe(true);
    page.abort();
  });

  it("leaves the way back to another page to the router, and keeps the address on screen", async () => {
    openPage(1, "/tasks/");
    history.pushState({ index: 2, scrollX: 0, scrollY: 0 }, "", "/agents/");
    const { pushURL, replaceURL, shownURL } = await import("./page");
    replaceURL("/agents/?agent=dev");
    pushURL("/agents/?agent=qa");
    const router: string[] = [];
    window.addEventListener("popstate", (ev) => {
      if (ev.state !== null) router.push(window.location.pathname);
    });

    await back();
    expect(router).toEqual([]);
    await back();
    expect(router).toEqual(["/tasks/"]);
    expect(shownURL()).toContain("/agents/?agent=dev");
  });
});

describe("goToHash", () => {
  it("leaves the router out once the query moved under it", async () => {
    openPage(2, "/tasks/?board=a");
    document.dispatchEvent(new Event("astro:page-load"));
    const { goToHash, replaceURL } = await import("./page");
    const { navigate } = await import("astro:transitions/client");
    vi.mocked(navigate).mockClear();

    await goToHash("#task-1");
    expect(navigate).toHaveBeenCalledWith("#task-1");

    replaceURL("/tasks/?board=b");
    await goToHash("#task-2");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/tasks/?board=b#task-2",
    );
  });
});
