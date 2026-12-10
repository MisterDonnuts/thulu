import { describe, expect, it, vi } from "vitest";

import type { Collection } from "../tests-api";
import { createCollectionsStore, type MembershipResult } from "./collections-store";

const col = (id: string) => ({ id, name: id }) as unknown as Collection;
const result = { undo: { case_ids: [], add: [], remove: [] } } as unknown as MembershipResult;

describe("createCollectionsStore", () => {
  it("loads once until invalidated, and tells the listeners", async () => {
    const load = vi.fn().mockResolvedValue([col("c1")]);
    const store = createCollectionsStore({ load, setMembership: vi.fn() });
    const heard = vi.fn();
    const ctl = new AbortController();
    store.onChange(heard, ctl.signal);
    await store.list();
    await store.list();
    expect(load).toHaveBeenCalledTimes(1);
    store.invalidate();
    expect(heard).toHaveBeenCalledTimes(1);
    await store.list();
    expect(load).toHaveBeenCalledTimes(2);
    ctl.abort();
    store.invalidate();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("forgets a failed load so the next call asks again", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([col("c1")]);
    const store = createCollectionsStore({ load, setMembership: vi.fn() });
    await expect(store.list()).rejects.toThrow("down");
    await expect(store.list()).resolves.toHaveLength(1);
  });

  it("invalidates after a membership change", async () => {
    const load = vi.fn().mockResolvedValue([]);
    const setMembership = vi.fn().mockResolvedValue(result);
    const store = createCollectionsStore({ load, setMembership });
    await store.list();
    const heard = vi.fn();
    store.onChange(heard, new AbortController().signal);
    const body = { case_ids: ["a"], add: ["c1"], remove: [] };
    await expect(store.setMembership(body)).resolves.toBe(result);
    expect(setMembership).toHaveBeenCalledWith(body);
    expect(heard).toHaveBeenCalledTimes(1);
    await store.list();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("ignores a listener whose signal already aborted", () => {
    const store = createCollectionsStore({ load: vi.fn(), setMembership: vi.fn() });
    const ctl = new AbortController();
    ctl.abort();
    const heard = vi.fn();
    store.onChange(heard, ctl.signal);
    store.invalidate();
    expect(heard).not.toHaveBeenCalled();
  });
});
