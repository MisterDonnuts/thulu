import { describe, expect, it } from "vitest";

import { parseSkillLink, skillLink, type SkillKind } from "./skill-link";

describe("skillLink", () => {
  it("reads back what it builds", () => {
    for (const kind of ["own", "system", "deleted"] as SkillKind[]) {
      const url = new URL(skillLink("release notes", kind), "https://example.com");
      expect(url.pathname).toBe("/skills/");
      expect(parseSkillLink(url.search)).toEqual({ name: "release notes", kind });
    }
  });

  it("names nothing without a skill", () => {
    expect(skillLink()).toBe("/skills/");
    expect(parseSkillLink("?workshop=skill")).toBeUndefined();
    expect(parseSkillLink("?skill=notes&kind=other")).toEqual({ name: "notes", kind: "own" });
  });
});
