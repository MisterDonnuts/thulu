import { describe, expect, it } from "vitest";

import { evidenceRedirectTarget, qaRedirectTarget } from "./qa-redirect";

describe("qaRedirectTarget", () => {
  it("lands on the projects list", () => {
    expect(qaRedirectTarget("")).toBe("/tests/");
  });

  it("keeps the project and the hash, and drops the old filters", () => {
    expect(qaRedirectTarget("?status=fail,blocked&q=log+in&project=p1", "#x")).toBe(
      "/tests/?project=p1#x",
    );
  });

  it("drops an old tab", () => {
    expect(qaRedirectTarget("?tab=runs&board_id=b1")).toBe("/tests/");
  });
});

describe("evidenceRedirectTarget", () => {
  it("keeps the tab, the filters and the hash", () => {
    expect(evidenceRedirectTarget("?tab=environments&env=e1", "#x")).toBe(
      "/tests/?tab=environments&env=e1#x",
    );
  });

  it("lands on the page when there is nothing to keep", () => {
    expect(evidenceRedirectTarget("")).toBe("/tests/");
  });
});
