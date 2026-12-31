import { describe, expect, it } from "vitest";

import type { Flow } from "../../test-flows";
import { flowStepText } from "../../test-flows";
import { flowsHTML, type FlowsView } from "./flows";

const flow = (over: Partial<Flow> = {}): Flow => ({
  id: "f1",
  project_id: "p1",
  name: "add-to-cart",
  description: "",
  params: ["qty"],
  start_path: "/products/:id",
  steps: [
    { kind: "fill", target: 'role=spinbutton[name="Quantity"]', value: "{{qty}}" },
    { kind: "click", target: 'role=button[name="Add"]' },
  ],
  version: 1,
  state: "active",
  source: "person",
  seen_in: 0,
  used_by: [],
  created_by: "ana",
  updated_by: "ana",
  created_at: "2026-12-21T10:00:00Z",
  updated_at: "2026-12-21T10:00:00Z",
  ...over,
});

const view = (flows: Flow[], over: Partial<FlowsView> = {}): FlowsView => ({
  project: "p1",
  flows,
  versions: {},
  canWrite: true,
  isPerson: true,
  ...over,
});

describe("flows tab", () => {
  it("lists a proposal with how many cases repeat it, and lets a person share or discard it", () => {
    const html = flowsHTML(view([flow({ state: "proposed", source: "induced", seen_in: 3 })]));
    expect(html).toContain("repeated in 3 cases");
    expect(html).toContain('data-tp-flow-approve="f1"');
    expect(html).toContain('data-tp-flow-discard="f1"');
    expect(html).toContain("starts on /products/:id");
  });

  it("an agent sees a proposal without the buttons", () => {
    const html = flowsHTML(view([flow({ state: "proposed", seen_in: 2 })], { isPerson: false }));
    expect(html).not.toContain("data-tp-flow-approve");
    expect(html).toContain("A person decides");
  });

  it("a shared flow links the cases that call it and offers its versions", () => {
    const html = flowsHTML(view([flow({ version: 3, used_by: [{ id: "c1", key: "EV-4" }] })]));
    expect(html).toContain("Called by 1 case:");
    expect(html).toContain("#case-EV-4");
    expect(html).toContain('data-tp-flow-versions="f1"');
    expect(html).toContain("version 3");
  });

  it("shows the versions of a flow ten at a time and says how many are left", () => {
    const versions = Array.from({ length: 13 }, (_, i) => ({
      version: 13 - i,
      description: "",
      params: [],
      start_path: "/cart",
      steps: [{ kind: "goto", url: `/step-${13 - i}` }],
      created_by: "ana",
      created_at: "2026-12-21T10:00:00Z",
    }));
    const html = flowsHTML(view([flow({ version: 13 })], { versions: { f1: versions } }));
    expect(html.match(/data-log-entry=/g)).toHaveLength(10);
    expect(html).toContain("ana · starts on /cart");
    expect(html).toContain("goto /step-13");
    expect(html).not.toContain("goto /step-3<");
    expect(html).toContain("data-log-more");
    expect(html).toContain('aria-label="Versions of add-to-cart"');
  });

  it("with no flows it says when they appear, and only a writer finds repeated steps", () => {
    expect(flowsHTML(view([]))).toContain("data-tp-flow-induce");
    expect(flowsHTML(view([], { canWrite: false }))).not.toContain("data-tp-flow-induce");
  });

  it("a step reads as its kind, target and value; a secret shows its name, never a value", () => {
    expect(flowStepText({ kind: "fill", target: "#pw", secret: "QA_PASSWORD" })).toBe(
      "fill #pw = $QA_PASSWORD",
    );
    expect(flowStepText({ kind: "goto", url: "/login" })).toBe("goto /login");
    expect(flowStepText({ kind: "click", target: "#go", label: "Sign in" })).toBe("Sign in");
  });
});
