import { describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import {
  errorCode,
  goalRow,
  isAssistant,
  memberLabel,
  olderWakes,
  parseLimit,
  recipientChoices,
  quietHours,
  settingsBody,
  wakeEntry,
  workspaceAssistant,
  type AssistantGoal,
  type AssistantWake,
} from "./assistant";
import { logLines } from "./ui/log";

describe("isAssistant / workspaceAssistant", () => {
  it("knows the assistant by its kind", () => {
    expect(isAssistant({ kind: "assistant" })).toBe(true);
    expect(isAssistant({ kind: "" })).toBe(false);
    expect(isAssistant({})).toBe(false);
    expect(isAssistant(null)).toBe(false);
    const list = [{ name: "coder" }, { name: "helper", kind: "assistant" }];
    expect(workspaceAssistant(list)?.name).toBe("helper");
    expect(workspaceAssistant([{ name: "coder", kind: "" }])).toBeUndefined();
  });
});

describe("errorCode", () => {
  it("reads the API's code, or nothing", () => {
    const e = new ApiError(409, "taken", {
      error: "taken",
      code: "agentstore.errors.assistant_exists",
    });
    expect(errorCode(e)).toBe("agentstore.errors.assistant_exists");
    expect(errorCode(new ApiError(500, "boom"))).toBe("");
    expect(errorCode(new Error("x"))).toBe("");
  });
});

describe("recipientChoices", () => {
  it("leaves viewers out and sorts by label", () => {
    const list = recipientChoices([
      { user_id: "u1", role: "viewer", email: "v@x.test" },
      { user_id: "u2", role: "owner", email: "zoe@x.test" },
      { user_id: "u3", role: "developer", email: "ana@x.test" },
      { user_id: "u4", role: "admin", name: "Bruno" },
    ]);
    expect(list.map((m) => m.user_id)).toEqual(["u3", "u4", "u2"]);
  });

  it("labels a member by name and email, else whatever it has", () => {
    expect(memberLabel({ user_id: "u", name: "Ana", email: "ana@x.test" })).toContain("ana@x.test");
    expect(memberLabel({ user_id: "u", name: "Ana", email: "ana@x.test" })).toContain("Ana");
    expect(memberLabel({ user_id: "u", email: "ana@x.test" })).toBe("ana@x.test");
    expect(memberLabel({ user_id: "u" })).toBe("u");
  });
});

describe("parseLimit", () => {
  it("takes empty as the default and refuses what the daemon would", () => {
    expect(parseLimit("", 500)).toBe(0);
    expect(parseLimit(" 12 ", 500)).toBe(12);
    expect(parseLimit("500", 500)).toBe(500);
    expect(parseLimit("501", 500)).toBeNull();
    expect(parseLimit("-1", 500)).toBeNull();
    expect(parseLimit("2.5", 500)).toBeNull();
    expect(parseLimit("abc", 60)).toBeNull();
  });
});

describe("settingsBody", () => {
  it("sends the recipient only when picked and caps the role at developer", () => {
    const none = { runsPerDay: 0, msgsPerHour: 0, answersPerTask: 0 };
    const quiet = { start: "22:00", end: "08:00", timezone: "America/Argentina/Buenos_Aires" };
    const off = { start: "", end: "", timezone: "" };
    expect(settingsBody("", "", none, off)).toEqual({
      max_role: "",
      runs_per_day: 0,
      msgs_per_hour: 0,
      answers_per_task: 0,
      quiet_start: "",
      quiet_end: "",
      timezone: "",
      auto_confirm: false,
    });
    expect(
      settingsBody(
        "u2",
        "developer",
        { runsPerDay: 40, msgsPerHour: 6, answersPerTask: 3 },
        quiet,
        true,
      ),
    ).toEqual({
      recipient_user_id: "u2",
      max_role: "developer",
      runs_per_day: 40,
      msgs_per_hour: 6,
      answers_per_task: 3,
      quiet_start: "22:00",
      quiet_end: "08:00",
      timezone: "America/Argentina/Buenos_Aires",
      auto_confirm: true,
    });
    expect(settingsBody("", "admin", none, off).max_role).toBe("");
  });
});

describe("quietHours", () => {
  const saved = { quiet_start: "22:00", quiet_end: "08:00", timezone: "Europe/Madrid" };
  it("keeps the saved zone until the hours change", () => {
    expect(quietHours("22:00", "08:00", saved, "UTC")?.timezone).toBe("Europe/Madrid");
    expect(quietHours("23:00", "08:00", saved, "UTC")?.timezone).toBe("UTC");
    expect(quietHours("23:00", "08:00", undefined, "UTC")?.timezone).toBe("UTC");
  });
  it("needs both hours, or none to turn it off", () => {
    expect(quietHours("22:00", "", saved, "UTC")).toBeNull();
    expect(quietHours("", "", saved, "UTC")).toEqual({ start: "", end: "", timezone: "" });
  });
});

describe("wakeEntry", () => {
  const wake = (id: string, over: Partial<AssistantWake> = {}): AssistantWake => ({
    id,
    cause: "events",
    status: "failed",
    detail: "model quota reached\nretry after 2 h",
    chat_id: "c1",
    events: 2,
    created_at: "2026-12-10T10:00:00Z",
    ...over,
  });

  it("folds wake-ups in a row that ended the same way", () => {
    const entries = [
      wake("w4", { status: "started", detail: undefined }),
      wake("w3"),
      wake("w2"),
      wake("w1", { events: 1 }),
    ].map(wakeEntry);
    expect(logLines(entries).map((l) => [l.entry.key, l.rest.length])).toEqual([
      ["w4", 0],
      ["w3", 1],
      ["w1", 0],
    ]);
  });

  it("keeps the error whole and the way into its chat", () => {
    const entry = wakeEntry(wake("w1"));
    expect(entry.detail).toBe("model quota reached\nretry after 2 h");
    expect(entry.meta).toContain("2");
    expect(entry.actionsHTML).toContain('data-as-chat="c1"');
    expect(wakeEntry(wake("w1", { chat_id: undefined })).actionsHTML).toBeUndefined();
  });
});

describe("olderWakes", () => {
  it("asks for what came before the last one held", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({
      wakes: [
        {
          id: "w1",
          cause: "manual",
          status: "started",
          events: 0,
          created_at: "2026-12-09T10:00:00Z",
        },
      ],
      more: false,
    });
    const page = await olderWakes({ key: "w 2", title: "" });
    expect(get).toHaveBeenCalledWith("/assistant/wakes?before=w%202");
    expect(page.entries.map((e) => e.key)).toEqual(["w1"]);
    expect(page.more).toBe(false);
  });
});

describe("goalRow", () => {
  const goal: AssistantGoal = {
    id: "g1",
    title: "Move the shop to the new checkout",
    board_id: "b 1",
    status: "open",
    summary: "<b>Two left</b>",
    done: 3,
    total: 5,
    moving: 1,
    waiting: 1,
  };
  it("links to its board and says how far it is", () => {
    const row = goalRow(goal);
    expect(row.titleHref).toBe("/tasks/?board=b%201");
    expect(row.metaHTML).toContain("3");
    expect(row.metaHTML).toContain("&lt;b&gt;Two left");
  });
  it("leaves out what moves and waits once it is over", () => {
    expect(goalRow({ ...goal, status: "done" }).metaHTML?.split(" · ")).toHaveLength(1);
  });
});
