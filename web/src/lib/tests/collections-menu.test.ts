// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Collection, EnvRef } from "../tests-api";
import {
  collectionsMenuEntries,
  membershipBody,
  membershipToast,
  openCollectionsMenu,
} from "./collections-menu";
import { createCollectionsStore, type MembershipResult } from "./collections-store";
import type { TestsCtx } from "./context";

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const staging: EnvRef = { id: "e1", label: "Staging", kind: "project", is_production: false };
const prod: EnvRef = { id: "e2", label: "Production", kind: "project", is_production: true };

function col(over: Partial<Collection>): Collection {
  return {
    id: "c1",
    project_id: "p1",
    name: "Smoke",
    version: 1,
    position: 0,
    mode: "pick",
    trigger: "deploy",
    schedule: "",
    schedule_tz: zone,
    schedule_preset: null,
    environment_ids: ["e1", "e2"],
    environments: [staging, prod],
    on_fail: "task",
    case_ids: [],
    case_count: 0,
    safe_count: 0,
    next_run_at: null,
    deploy_repos: [],
    last: [],
    squares: [],
    can: { edit: { allowed: true }, delete: { allowed: true }, run: { allowed: true } },
    ...over,
  } as unknown as Collection;
}

const smoke = col({ case_ids: ["a"] });
const login = col({
  id: "c2",
  name: "Login",
  position: 1,
  case_ids: ["a", "b", "c"],
  trigger: "manual",
  environments: [staging],
});
const nightly = col({
  id: "c3",
  name: "Nightly",
  position: 2,
  mode: "all",
  trigger: "schedule",
  schedule: "0 3 * * *",
});

describe("collectionsMenuEntries", () => {
  it("draws one box per collection in position order, with its state", () => {
    const entries = collectionsMenuEntries([nightly, login, smoke], ["a", "b", "c"]);
    expect(entries.map((e) => ("title" in e ? e.title : "—"))).toEqual([
      "Smoke",
      "Login",
      "Nightly",
      "—",
      "New collection with these 3",
    ]);
    expect(entries[0]).toMatchObject({ checked: "mixed", box: true, sub: "1 of 3 already in" });
    expect(entries[1]).toMatchObject({ checked: true, sub: "All already in" });
    expect(entries[2]).toMatchObject({
      checked: true,
      disabled: true,
      sub: "Runs the whole library",
    });
  });

  it("shows the collection's summary for a single case and for none in", () => {
    const one = collectionsMenuEntries([smoke], ["a"]);
    expect(one[0]).toMatchObject({
      checked: true,
      sub: "After every deploy, on Staging and Production",
    });
    expect(one[2]).toMatchObject({ title: "New collection with this case" });
    const none = collectionsMenuEntries([login], ["x", "y"]);
    expect(none[0]).toMatchObject({ checked: false, sub: "By hand, on Staging" });
  });

  it("turns a collection the caller may not edit off, saying why", () => {
    const locked = col({
      can: { ...smoke.can, edit: { allowed: false, reason: "viewer" } },
    });
    expect(collectionsMenuEntries([locked], ["a"])[0]).toMatchObject({ disabled: true });
  });

  it("offers only the new collection when there is none", () => {
    expect(collectionsMenuEntries([], ["a"])).toHaveLength(1);
  });

  it("offers no new collection under Sin proyecto, and says why when it lists none", () => {
    const titles = collectionsMenuEntries([smoke], ["a"], false).map((e) =>
      "title" in e ? e.title : "—",
    );
    expect(titles).toEqual(["Smoke"]);
    expect(collectionsMenuEntries([], ["a"], false)).toEqual([
      { note: "There are no collections without a project. They are created inside a project." },
    ]);
  });
});

describe("membershipBody", () => {
  it("removes when all are in, adds otherwise", () => {
    expect(membershipBody(login, ["a", "b"])).toEqual({
      case_ids: ["a", "b"],
      add: [],
      remove: ["c2"],
    });
    expect(membershipBody(smoke, ["a", "b"])).toEqual({
      case_ids: ["a", "b"],
      add: ["c1"],
      remove: [],
    });
  });
});

const baseResult: Partial<MembershipResult> = {
  collections: [],
  added: {},
  removed: {},
  prod_staging_only: {},
  undo: { case_ids: ["b"], add: [], remove: ["c1"] },
};
const res = (over: Partial<MembershipResult>): MembershipResult =>
  ({ ...baseResult, ...over }) as MembershipResult;

describe("membershipToast", () => {
  it("names one case by its key and counts several", () => {
    expect(membershipToast(smoke, res({ added: { c1: ["b"] } }), { b: "EV-3" })).toBe(
      "Added EV-3 to Smoke.",
    );
    expect(membershipToast(smoke, res({ added: { c1: ["b", "c"] } }))).toBe(
      "Added 2 cases to Smoke.",
    );
    expect(membershipToast(login, res({ removed: { c2: ["a"] } }), { a: "EV-1" })).toBe(
      "Removed EV-1 from Login.",
    );
  });

  it("names the one case by the key the response lists", () => {
    // The API answers with keys in added/removed, not with the ids the caller sent.
    expect(membershipToast(smoke, res({ added: { c1: ["EV-5"] } }), { k5: "EV-5" })).toBe(
      "Added EV-5 to Smoke.",
    );
    expect(membershipToast(login, res({ removed: { c2: ["EV-4"] } }))).toBe(
      "Removed EV-4 from Login.",
    );
  });

  it("says which cases stay out of production", () => {
    expect(
      membershipToast(smoke, res({ added: { c1: ["b", "c"] }, prod_staging_only: { c1: ["c"] } })),
    ).toBe(
      "Added 2 cases to Smoke. 1 of them runs only on Staging because it isn't safe for production.",
    );
    // One case, already named: "it", not "1".
    expect(
      membershipToast(smoke, res({ added: { c1: ["EV-5"] }, prod_staging_only: { c1: ["x"] } })),
    ).toBe("Added EV-5 to Smoke. It runs only on Staging because it isn't safe for production.");
    const prodOnly = col({ environments: [prod] });
    expect(
      membershipToast(
        prodOnly,
        res({ added: { c1: ["b"] }, prod_staging_only: { c1: ["b", "c"] } }),
      ),
    ).toContain("2 don't run on production because they aren't safe.");
  });
});

describe("openCollectionsMenu", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function setup(cols: Collection[]) {
    document.body.innerHTML =
      '<div class="bar"><button type="button" id="trig">Collections</button></div>';
    const anchor = document.getElementById("trig") as HTMLElement;
    const result = res({
      added: { c1: ["b"] },
      undo: { case_ids: ["b"], add: [], remove: ["c1"] },
    });
    const setMembership = vi.fn().mockResolvedValue(result);
    const ctl = new AbortController();
    const ctx = {
      signal: ctl.signal,
      collections: createCollectionsStore({ load: () => Promise.resolve(cols), setMembership }),
      toast: vi.fn(),
      undoToast: vi.fn(),
      go: vi.fn(),
    } as unknown as TestsCtx;
    return { anchor, ctx, setMembership, result, ctl };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("opens next to its trigger with the collections, and applies a pick at once with undo", async () => {
    const { anchor, ctx, setMembership, result } = setup([smoke, nightly]);
    const done = vi.fn();
    openCollectionsMenu(anchor, ["a", "b"], ctx, { onDone: done, keys: { b: "EV-3" } });
    await flush();
    const menu = anchor.nextElementSibling as HTMLElement;
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.hidden).toBe(false);
    expect(anchor.getAttribute("aria-expanded")).toBe("true");
    const items = menu.querySelectorAll<HTMLElement>('[role^="menuitem"]');
    expect(items).toHaveLength(3);
    expect(items[0].getAttribute("aria-checked")).toBe("mixed");
    expect(items[1].getAttribute("aria-disabled")).toBe("true");

    items[0].click();
    await flush();
    expect(menu.hidden).toBe(true);
    expect(setMembership).toHaveBeenCalledWith({ case_ids: ["a", "b"], add: ["c1"], remove: [] });
    expect(done).toHaveBeenCalledTimes(1);
    const [msg, undo] = vi.mocked(ctx.undoToast).mock.calls[0];
    expect(msg).toBe("Added EV-3 to Smoke.");
    await undo();
    expect(setMembership).toHaveBeenLastCalledWith(result.undo);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("hands the cases to Colecciones for a new collection", async () => {
    const { anchor, ctx, setMembership } = setup([smoke]);
    openCollectionsMenu(anchor, ["a", "b"], ctx);
    await flush();
    const items = anchor.nextElementSibling?.querySelectorAll<HTMLElement>('[role^="menuitem"]');
    items?.[1].click();
    await flush();
    expect(setMembership).not.toHaveBeenCalled();
    expect(ctx.go).toHaveBeenCalledWith(
      { tab: "collections" },
      { handoff: { newCollection: { caseIds: ["a", "b"] } } },
    );
  });

  it("binds once per trigger and lets the trigger toggle it", async () => {
    const { anchor, ctx } = setup([smoke]);
    openCollectionsMenu(anchor, ["a"], ctx);
    await flush();
    anchor.click();
    expect((anchor.nextElementSibling as HTMLElement).hidden).toBe(true);
    openCollectionsMenu(anchor, ["a", "b"], ctx);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    anchor.click();
    const menu = anchor.nextElementSibling as HTMLElement;
    expect(menu.hidden).toBe(false);
    expect(menu.querySelector(".menu-sub")?.textContent).toBe("1 of 2 already in");
  });

  it("says why when the collections do not load", async () => {
    const { anchor, ctx } = setup([]);
    ctx.collections.list = () => Promise.reject(new Error("down"));
    openCollectionsMenu(anchor, ["a"], ctx);
    await flush();
    expect(ctx.toast).toHaveBeenCalledWith("down", "err");
  });

  it("shows the API's message when a pick fails", async () => {
    const { anchor, ctx, setMembership } = setup([smoke]);
    setMembership.mockRejectedValueOnce(new Error("Not allowed"));
    openCollectionsMenu(anchor, ["b"], ctx);
    await flush();
    anchor.nextElementSibling?.querySelector<HTMLElement>('[role^="menuitem"]')?.click();
    await flush();
    expect(ctx.toast).toHaveBeenCalledWith("Not allowed", "err");
    expect(ctx.undoToast).not.toHaveBeenCalled();
  });
});
