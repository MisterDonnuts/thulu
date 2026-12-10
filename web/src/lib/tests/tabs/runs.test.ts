// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { NOW, batch } from "../fixtures.test";
import {
  batchAt,
  byCell,
  chipsHTML,
  collectionCell,
  emptyRunsHTML,
  filterTagHTML,
  resultHTML,
  runsTableHTML,
  whereCell,
  whereOf,
} from "./runs";

describe("Corridas", () => {
  it("reads where from the URL", () => {
    expect(whereOf(new URLSearchParams("where=production"))).toBe("production");
    expect(whereOf(new URLSearchParams("where=x"))).toBe("all");
  });

  it("draws the chips with separate counts", () => {
    const html = chipsHTML({ all: 24, staging: 14, production: 6, branches: 4 }, "staging");
    expect(html).toContain("Task branches");
    expect(html).toMatch(
      /data-tp-where="staging"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-tp-where="staging"/,
    );
    expect(html).toContain(">24<");
  });

  it("names deleted and missing collections", () => {
    expect(collectionCell(batch({ collection_name: "" }))).toEqual({
      html: '<span class="tp-muted">deleted collection</span>',
    });
    expect(collectionCell(batch({ collection_id: "" }))).toEqual({ text: "—" });
  });

  it("says where a sandbox batch ran", () => {
    expect(
      whereCell(
        batch({ environment_kind: "sandbox", task_key: "SHOP-3043", source_branch: "task-e1a9" }),
      ),
    ).toEqual(["SHOP-3043", "branch task-e1a9"]);
    expect(whereCell(batch({ environment_kind: "sandbox", source_branch: "main" }))).toEqual([
      "branch main",
    ]);
    expect(whereCell(batch())).toEqual(["Staging"]);
  });

  it("says who started a batch", () => {
    expect(byCell(batch({ trigger: "deploy", trigger_ref: "8c1f2a0" }))).toBe("deploy 8c1f2a0");
    expect(byCell(batch({ trigger: "schedule" }))).toBe("schedule");
    expect(byCell(batch({ trigger: "manual", created_by: "Ana" }))).toBe("Ana");
    expect(byCell(batch({ trigger: "candidate" }))).toBe("check on main");
    expect(byCell(batch({ trigger: "agent" }))).toBe("task");
  });

  it("reads a person's signature, not the raw identity", () => {
    expect(byCell(batch({ trigger: "manual", created_by: "user" }))).toBe("a person");
    expect(byCell(batch({ trigger: "api", created_by: "user:u-91" }))).toBe("a person");
    expect(byCell(batch({ trigger: "manual", created_by: "" }))).toBe("a person");
    expect(byCell(batch({ trigger: "api", created_by: "key:ci" }))).toBe("key ci");
    expect(byCell(batch({ trigger: "api", created_by: "agent:tester" }))).toBe("tester");
    expect(byCell(batch({ trigger: "manual", created_by: "ana@acme.dev" }))).toBe("ana@acme.dev");
  });

  it("dates a batch by its end, as Resumen does", () => {
    const b = batch({ created_at: "2026-12-09T22:10:30Z", finished_at: "2026-12-09T22:11:05Z" });
    expect(batchAt(b)).toBe("2026-12-09T22:11:05Z");
    expect(batchAt(batch({ created_at: "2026-12-09T22:10:30Z", finished_at: null }))).toBe(
      "2026-12-09T22:10:30Z",
    );
  });

  it("shows the result or a live badge", () => {
    expect(resultHTML(batch())).toContain("6/6");
    expect(resultHTML(batch({ status: "running" }))).toContain("Running");
    expect(resultHTML(batch({ status: "running" }))).toContain("dot-pulse");
  });

  it("draws the table and the duration", () => {
    const html = runsTableHTML([batch()], NOW);
    expect(html).toContain("table-wrap");
    expect(html).toMatch(/^<div class="panel[^"]*tp-runs-card"/);
    expect(html).toContain("4 min 50 s");
  });

  it("shows the removable filter tag", () => {
    const p = new URLSearchParams("collection_id=c1&environment_id=e1");
    expect(filterTagHTML(p, [batch()])).toContain("Smoke · Staging");
    expect(filterTagHTML(new URLSearchParams(), [batch()])).toBe("");
  });

  it("names the filter from the lists when the collection has not run", () => {
    const p = new URLSearchParams("collection_id=c9&environment_id=e9");
    expect(filterTagHTML(p, [])).toContain("Collection · Environment");
    const names = {
      collections: new Map([["c9", "Smoke"]]),
      environments: new Map([["e9", "E2E prod"]]),
    };
    expect(filterTagHTML(p, [], names)).toContain("Smoke · E2E prod");
  });

  it("says a filtered collection was deleted, as the rows do", () => {
    const p = new URLSearchParams("collection_id=c9");
    const names = { collections: new Map([["c1", "Smoke"]]), environments: new Map() };
    expect(filterTagHTML(p, [], names)).toContain("deleted collection");
    const orphan = batch({ collection_id: "c9", collection_name: "" });
    expect(filterTagHTML(p, [orphan])).toContain("deleted collection");
    // The list failed and nothing ran: nothing says it is gone.
    expect(filterTagHTML(p, [], { environments: new Map() })).toContain("Collection");
    expect(filterTagHTML(p, [], { environments: new Map() })).not.toContain("deleted");
  });

  it("explains the empty tab with the task numbers", () => {
    expect(emptyRunsHTML({ total: 70, with_video: 24, tasks: 5 })).toContain(
      "Today&#39;s tests run inside the tasks: 70 runs in 5 tasks, 24 with video.",
    );
  });
});
