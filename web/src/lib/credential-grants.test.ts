import { expect, it } from "vitest";
import { grantOptions, isGranted, toGrant, type GrantTarget } from "./credential-grants";
import type { Grant } from "./credentials";

const targets: GrantTarget[] = [
  { type: "workspace", id: "", label: "Every task" },
  { type: "project", id: "p1", label: "Web" },
];
const granted: Grant[] = [
  { subject_type: "project", subject_id: "p1" },
  { subject_type: "environment", subject_id: "e9" },
];

it("keeps a grant whose environment did not load when the list is saved again", () => {
  const options = grantOptions(targets, granted);
  expect(options.map((o) => o.label)).toEqual(["Every task", "Web", "e9"]);
  expect(options.filter((o) => isGranted(o, granted)).map(toGrant)).toEqual(granted);
});

it("adds nothing when every grant is known", () => {
  expect(grantOptions(targets, [granted[0]])).toEqual(targets);
  expect(toGrant(targets[0])).toEqual({ subject_type: "workspace" });
});
