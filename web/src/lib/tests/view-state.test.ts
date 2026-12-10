import { describe, expect, it } from "vitest";

import { ApiError } from "../api";
import { errorText, loadErrorHTML, loadingHTML, staleHTML } from "./view-state";

describe("view states", () => {
  it("draws a named skeleton per kind", () => {
    for (const kind of ["cards", "rows", "case"] as const) {
      const html = loadingHTML(kind);
      expect(html).toContain(`class="tp-loading tp-loading-${kind}" role="status"`);
      expect(html).toContain("Loading…");
      expect(html).toContain("skeleton");
    }
  });

  it("says what failed and offers to try again", () => {
    const html = loadErrorHTML(new ApiError(500, "The daemon is down"), "data-tp-retry");
    expect(html).toContain("Couldn&#39;t load this");
    expect(html).toContain("The daemon is down");
    expect(html).toContain("data-tp-retry");
    expect(html).toContain("Try again");
  });

  it("says a project does not exist instead of offering to try again", () => {
    for (const code of [
      "project.errors.not_found",
      "project.not_found",
      "api.scope.errors.project_not_found",
      "api.evidence.errors.project_not_found",
    ]) {
      const err = new ApiError(404, "no se encontró el proyecto: nonexist", { code });
      const html = loadErrorHTML(err, "data-tp-retry");
      expect(html).toContain("That project doesn&#39;t exist.");
      expect(html).toContain('href="/tests/"');
      expect(html).not.toContain("data-tp-retry");
    }
    for (const code of ["evidence.errors.case_not_found", "evidence.errors.not_found"]) {
      const other = new ApiError(404, "gone", { code });
      expect(loadErrorHTML(other, "data-tp-retry")).toContain("data-tp-retry");
    }
  });

  it("keeps the data and warns that it is old", () => {
    expect(staleHTML()).toContain("callout-warn");
    expect(staleHTML()).toContain("Couldn&#39;t refresh");
  });

  it("falls back to a generic line", () => {
    expect(errorText(new Error(""))).toBe("Something went wrong. Try again.");
    expect(errorText("x")).toBe("x");
  });
});
