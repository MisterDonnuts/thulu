import { describe, expect, it } from "vitest";
import { decisionEntry, reasonText, type DecisionRecord } from "./credential-decisions";

const decision = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id: "d1",
  credential_id: "c1",
  task_id: "t1",
  task_title: "Export the invoices",
  task_board_id: "b1",
  stage: "dev",
  stage_label: "Development",
  server: "github",
  tool: "pr_create",
  allowed: true,
  reason: "ok",
  created_at: "2026-12-28T10:00:00Z",
  ...over,
});
const entry = (over?: Partial<DecisionRecord>) =>
  decisionEntry(decision(over), (id) => `name of ${id}`);

describe("decisionEntry", () => {
  it("tells the tool, the verdict, the credential, the task, the stage and the reason", () => {
    const e = entry();
    expect(e.title).toBe("github/pr_create");
    expect(e.badgeHTML).toContain("Allowed");
    expect(e.meta).toBe("name of c1 · Export the invoices · stage Development");
    expect(entry({ allowed: false, reason: "missing_capability" }).detail).toBe(
      reasonText("missing_capability"),
    );
    expect(e.actionsHTML).toContain('href="');
  });

  it("leaves out the reason of an allowed call, which only repeats the verdict", () => {
    expect(entry().detail).toBeUndefined();
    expect(entry({ reason: "no_credential_needed" }).detail).toBe(
      reasonText("no_credential_needed"),
    );
  });

  it("shows the id of a task that is gone, without a link", () => {
    const e = entry({ task_title: undefined });
    expect(e.meta).toContain("t1");
    expect(e.actionsHTML).toBeUndefined();
  });

  it("copes with a call that used no credential and no task, and escapes the tool", () => {
    const e = entry({
      credential_id: undefined,
      task_id: undefined,
      task_title: undefined,
      tool: "<b>",
    });
    expect(e.meta).toBeUndefined();
    expect(e.titleHTML).not.toContain("<b>");
  });

  it("folds the same decision in a row, and never a refusal with an allowed call", () => {
    expect(entry().same).toBe(entry({ id: "d2" }).same);
    expect(entry().same).not.toBe(entry({ allowed: false }).same);
    expect(entry().same).not.toBe(entry({ task_id: "t2" }).same);
  });

  it("shows a reason it does not know as sent", () => {
    expect(reasonText("new_reason")).toBe("new_reason");
  });
});
