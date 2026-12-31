// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { project } from "../fixtures.test";
import {
  attentionOf,
  healthHTML,
  noProjectCardHTML,
  projectCardHTML,
  projectsHTML,
} from "./projects";

describe("projects landing", () => {
  it("shows the library health", () => {
    expect(healthHTML(project())).toContain("31/34 pass");
    expect(healthHTML(project())).toContain("badge-warn");
    expect(healthHTML(project({ library_passing: 34 }))).toContain("badge-ok");
    expect(healthHTML(project({ library_cases: 0 }))).toContain("no library");
  });

  it("turns notices into attention badges", () => {
    expect(
      attentionOf(
        { kind: "case_failing", args: { key: "EV-14", env: "Staging" }, href_tab: "" },
        true,
      )?.label,
    ).toBe("EV-14 fails on Staging");
    expect(
      attentionOf({ kind: "candidates", args: { count: 4 }, href_tab: "" }, false)?.label,
    ).toBe("4 candidates to review");
    expect(attentionOf({ kind: "candidates", args: { count: 4 }, href_tab: "" }, true)?.label).toBe(
      "4 to review",
    );
    expect(attentionOf({ kind: "nope", args: {}, href_tab: "" }, true)).toBeNull();
  });

  it("counts blocked runs and collections in the singular when there is one", () => {
    const d = document.createElement("div");
    d.innerHTML = projectCardHTML(project({ blocked_runs: 1 }));
    expect(d.textContent).toMatch(/blocked run1/);
    expect(d.textContent).not.toContain("blocked runs");
    expect(d.textContent).toContain("passed with video");
    d.innerHTML = projectCardHTML(project({ blocked_runs: 26 }));
    expect(d.textContent).toMatch(/blocked runs26/);
    d.innerHTML = noProjectCardHTML({ library_cases: 1, collections: 1 });
    expect(d.querySelectorAll(".tp-pc-stats .stat-label").item(1).textContent).toBe("collection");
  });

  it("links a card to its project", () => {
    expect(projectCardHTML(project())).toContain('href="/tests/?project=p1"');
  });

  it("adds Sin proyecto when cases have no project", () => {
    const html = projectsHTML({
      projects: [project()],
      unassigned: { library_cases: 2, collections: 1 },
    });
    expect(html).toContain("/tests/?project=none");
    expect(noProjectCardHTML({ library_cases: 2, collections: 1 })).toContain("collections");
  });

  it("explains an empty landing", () => {
    expect(
      projectsHTML({ projects: [], unassigned: { library_cases: 0, collections: 0 } }),
    ).toContain("No tests yet");
  });
});
