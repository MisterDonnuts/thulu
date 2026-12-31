import assert from "node:assert/strict";
import { test } from "node:test";

import { compileSteps } from "../evidence/library.js";
import { flowsAt, pathMatches } from "../evidence/page-path.js";
import { parseLibrary } from "../evidence/schema.js";

test("a page template matches any one segment where it says :name, {name} or *", () => {
  assert.ok(pathMatches("/products/:id", "/products/42"));
  assert.ok(pathMatches("/a/{x}/b/", "/a/7/b"));
  assert.ok(pathMatches("/", "/"));
  assert.ok(!pathMatches("/products/:id", "/products/42/reviews"));
  assert.ok(!pathMatches("/cart", "/checkout"));
});

test("the flows for a page are those that start on it, then those that open their own", () => {
  const lib = { flows: { login: { steps: [] }, add: { start: "/products/:id", steps: [] }, pay: { start: "/checkout", steps: [] } } };
  assert.deepEqual(flowsAt(lib, "https://shop.example.com/products/9?x=1").map((f) => f.name), ["add", "login"]);
  assert.deepEqual(flowsAt({}, "about:blank"), []);
});

test("a flow that needs a page compiles with its precondition in front", () => {
  const lib = parseLibrary({ flows: {
    add: { params: ["qty"], start: "/products/:id", steps: [{ kind: "fill", target: "#qty", value: "{{qty}}" }] },
    open: { steps: [{ kind: "goto", url: "/" }] },
  } });
  const steps = compileSteps([{ kind: "use", flow: "add", params: { qty: "2" } }, { kind: "use", flow: "open" }], lib);
  assert.deepEqual(steps.map((s) => s.kind), ["precondition", "fill", "goto"]);
  assert.deepEqual(steps[0], { kind: "precondition", flow: "add", path: "/products/:id" });
  assert.equal(steps[1].value, "2");
});
