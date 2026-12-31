import { describe, expect, it } from "vitest";

import { ApiError } from "./api";
import { pendingTaskCount } from "./move-picker";

describe("pendingTaskCount", () => {
  it("reads the count off the refusal", () => {
    expect(pendingTaskCount(new ApiError(409, "board not empty", { task_count: 12 }))).toBe(12);
  });

  it("is zero for a refusal that was about something else", () => {
    expect(pendingTaskCount(new ApiError(400, "bad id", { error: "bad id" }))).toBe(0);
    expect(pendingTaskCount(new ApiError(500, "boom"))).toBe(0);
    expect(pendingTaskCount(new Error("offline"))).toBe(0);
    expect(pendingTaskCount(undefined)).toBe(0);
  });

  it("is zero when the server says zero, so no picker is offered", () => {
    expect(pendingTaskCount(new ApiError(409, "", { task_count: 0 }))).toBe(0);
  });
});
