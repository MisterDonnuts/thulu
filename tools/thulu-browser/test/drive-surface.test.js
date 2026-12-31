import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { drive } from "../drive/core/drive.js";
import { newLedger } from "../drive/core/ledger.js";
import { webSurface } from "../drive/web/surface.js";

function fakeApp() {
  let screen = "cart";
  const made = [];
  const look = () => screen === "cart"
    ? { url: "app://cart", title: "Cart", headings: ["Cart"], text: "One book, 12 USD", elements: [
      { id: "e1", kind: "click", role: "button", name: "Pay", states: [], inView: true },
      { id: "e2", kind: "click", role: "button", name: "Empty cart", states: [], inView: true },
    ] }
    : { url: "app://receipt", title: "Receipt", headings: ["Thanks"], text: "Paid 12 USD. Order 81.", elements: [
      { id: "e3", kind: "click", role: "button", name: "Done", states: [], inView: true },
    ] };
  const surface = {
    observe: async () => look(),
    settle: async () => {},
    where: () => look().url,
    shot: async () => null,
    boxes: async () => ({}),
    readAgain: async (obs, id) => ({ obs, el: obs.elements.find((e) => e.id === id) }),
    async act(action, { A, obs }) {
      const el = obs.elements.find((e) => e.id === A.click_target?.choice);
      made.push(`${action} ${el?.name}`);
      if (el?.name === "Pay") screen = "receipt";
      return { kind: action, ok: true, el: el?.id, sig: el?.id, summary: `clicked ${el?.id}` };
    },
    async watch() {
      const from = look().url;
      return { end: async () => ({ where: look().url, moved: look().url !== from, requested: true, wrote: true, said: [], refused: [], dialogs: [] }) };
    },
    notKept: async () => [],
    wrote: () => true,
    wait: async () => {},
  };
  return { surface, made };
}

describe("drive on a surface that is not a page", () => {
  it("clicks by element id, reads the answer and ends on the goal", async () => {
    const { surface, made } = fakeApp();
    const id = (body, name) => body.state.interactive_elements.find((l) => l.includes(`"${name}"`))?.split(":")[0];
    const ask = async (body) => {
      if (body.state.page?.url === "app://receipt" || body.state.url === "app://receipt" || id(body, "Done")) {
        return { answers: { done: { noul: 0.98 }, action: { choice: "stuck", probabilities: { stuck: 0.6 } } } };
      }
      return { answers: { done: { noul: 0.02 }, action: { choice: "click", probabilities: { click: 0.95 } },
        click_target: { choice: id(body, "Pay"), probabilities: { [id(body, "Pay")]: 0.95 } } } };
    };
    const out = await drive({ surface, ask, goal: "Pay for the cart", control: { stop: false }, emit: () => {} });
    assert.deepEqual(made, ["click Pay"]);
    assert.equal(out.result, "done", out.reason);
    assert.match(out.history.join("\n"), /now at app:\/\/receipt/);
  });

  it("makes a listed wait on the surface, ten seconds at a time", async () => {
    const { surface } = fakeApp();
    const waits = [];
    surface.wait = async (ms, label) => { waits.push([ms, label]); };
    const goal = "1) Listen";
    const ask = async (body) => ({ answers: Object.fromEntries(Object.keys(body.questions).map((k) => [k, k === "action"
      ? { choice: "stuck", probabilities: { stuck: 0.9 } } : { noul: 0.02 }])) });
    await drive({ surface, ask, goal, control: { stop: false }, emit: () => {}, maxSteps: 3,
      ledger: newLedger(goal, [{ do: "Listen", done_when: "the song ends", steps: ["wait about 25 seconds", "press Pay"] }]) });
    const label = "wait about 25 seconds";
    assert.deepEqual(waits.slice(0, 3), [[10000, label], [10000, label], [5000, label]]);
  });
});

describe("the browser's wait", () => {
  it("records a wait that has a label and only pauses without one", async () => {
    const made = [];
    const page = { waitForTimeout: async (ms) => { made.push(["pause", ms]); } };
    const surface = webSurface({ page: () => page, actions: { wait: async (ms, label) => { made.push(["recorded", ms, label]); } } });
    await surface.wait(1500);
    await surface.wait(5000, "wait 5 seconds");
    assert.deepEqual(made, [["pause", 1500], ["recorded", 5000, "wait 5 seconds"]]);
  });
});
