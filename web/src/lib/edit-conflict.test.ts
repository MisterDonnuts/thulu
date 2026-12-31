// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import {
  conflictTexts,
  hideConflict,
  saveTaskText,
  settingConflicts,
  showConflict,
  StaleText,
} from "./edit-conflict";

afterEach(() => vi.restoreAllMocks());

const refusal = (conflicts: unknown) => new ApiError(409, "changed", { code: "x", conflicts });

describe("saveTaskText", () => {
  it("names the version it is based on and answers the one it left", async () => {
    const patch = vi
      .spyOn(api, "patch")
      .mockResolvedValue({ versions: { title: { version: "v2" } } });
    expect(await saveTaskText("t1", "title", "New", "v1")).toBe("v2");
    expect(patch).toHaveBeenCalledWith("/tasks/t1", {
      title: "New",
      base_versions: { title: "v1" },
    });
  });

  it("sends no version when it knows none", async () => {
    const patch = vi.spyOn(api, "patch").mockResolvedValue({});
    expect(await saveTaskText("t1", "body", "New", "")).toBe("");
    expect(patch).toHaveBeenCalledWith("/tasks/t1", { body: "New" });
  });

  it("throws the stored text with who left it and when", async () => {
    vi.spyOn(api, "patch").mockRejectedValue(
      refusal([
        {
          field: "body",
          current: "Theirs",
          version: "v2",
          changed_by: "agent:planner",
          changed_at: "x",
        },
      ]),
    );
    const err = await saveTaskText("t1", "body", "Mine", "v1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StaleText);
    expect((err as StaleText).conflict).toEqual({
      current: "Theirs",
      version: "v2",
      by: "agent:planner",
      at: "x",
    });
  });

  it("leaves every other refusal as it came", async () => {
    for (const other of [
      new ApiError(409, "gate", { code: "gate" }),
      refusal([{ field: "title", current: "x", version: "v" }]),
      new TypeError("offline"),
    ]) {
      vi.spyOn(api, "patch").mockRejectedValue(other);
      await expect(saveTaskText("t1", "body", "Mine", "v1")).rejects.toBe(other);
    }
  });
});

describe("settingConflicts", () => {
  it("reads the conflicts of a refused save, and none from another refusal", () => {
    expect(
      settingConflicts(refusal([{ setting: "sandbox.max", current: 4, version: "v2" }])),
    ).toEqual([{ setting: "sandbox.max", current: 4, version: "v2" }]);
    expect(settingConflicts(new ApiError(400, "bad", { setting: "sandbox.max" }))).toEqual([]);
  });
});

describe("the notice", () => {
  it("says who changed the text when that is known", () => {
    const viewer = { email: "ana@example.com" };
    const title = (by?: string) => conflictTexts({ by }, viewer).title;
    expect(title("agent:planner")).toContain("planner");
    expect(title("agent:planner")).not.toContain("agent:");
    expect(title("luis@example.com")).toContain("luis@example.com");
    expect(
      new Set([title("ana@example.com"), title(undefined), title("luis@example.com")]).size,
    ).toBe(3);
    expect(title("user")).toBe(title(undefined));
  });

  it("shows the other text as text, and runs the choice", () => {
    const host = document.createElement("div");
    host.hidden = true;
    const onMine = vi.fn();
    const onTheirs = vi.fn();
    showConflict(host, { title: "T", body: "B", theirs: "<b>x</b>", onMine, onTheirs });
    expect(host.hidden).toBe(false);
    expect(host.querySelector("pre")?.textContent).toBe("<b>x</b>");
    host.querySelector<HTMLButtonElement>("[data-conflict-mine]")?.click();
    host.querySelector<HTMLButtonElement>("[data-conflict-theirs]")?.click();
    expect([onMine.mock.calls.length, onTheirs.mock.calls.length]).toEqual([1, 1]);
    hideConflict(host);
    expect([host.hidden, host.childElementCount]).toEqual([true, 0]);
  });

  it("says so when the other text is empty", () => {
    const host = document.createElement("div");
    showConflict(host, { title: "T", body: "B", theirs: "", onMine: vi.fn(), onTheirs: vi.fn() });
    expect(host.querySelector("pre")?.textContent).toBeTruthy();
  });
});
