import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_RETOUCHES, asCase, countRetouch, playUntilFailure, relative, replayHandlers, stepsToPlay }
  from "../evidence/replay.js";

const LIBRARY_TAKE = {
  base_url: "http://staging:3000",
  steps: [
    { kind: "goto", url: "http://staging:3000/login", label: "Open the login" },
    { kind: "fill", target: "#email", secret: "BUYER_EMAIL", label: "Type the email" },
    { kind: "click", target: "role=button[name=\"Sign in\"]", label: "Sign in" },
    { kind: "click", target: "role=link[name=\"Pliers\"]", label: "Open the pliers" },
    { kind: "verify", check: "text", target: "#price", expected: "$8.700", case: "Price", label: "The price" },
  ],
};

function fakeSession({ failAt = "", observed = "$8.700" } = {}) {
  const pages = { "Sign in": "/catalog", "Open the pliers": "/products/201", "Open the login": "/login" };
  const kept = [];
  const s = {
    url: "http://preview:3000/",
    secrets: [],
    page: { url: () => s.url, title: async () => "Shop" },
    take: {
      perform: async (step, secret) => {
        if (step.label === failAt) throw new Error(`no element for ${step.target}\nat line 2`);
        if (secret !== undefined) s.secrets.push([step.secret, secret]);
        if (pages[step.label]) s.url = `http://preview:3000${pages[step.label]}`;
        kept.push(step);
        if (step.kind === "verify") return { pass: step.expected === observed, expected: step.expected, observed };
        return undefined;
      },
      performFlow: async (use) => { kept.push(use); },
      entries: () => kept.map((step, i) => ({ index: i + 2, label: step.label })),
    },
    kept,
  };
  return s;
}

function handler(s, take = LIBRARY_TAKE) {
  const fetched = [];
  const h = replayHandlers({
    requireSession: () => s,
    describePage: async () => ({ title: "Shop", url: s.url, elements: ["[1] <button> \"Log in\""] }),
    fetchCase: async (key) => { fetched.push(key); return { key, take }; },
    secret: async (name) => `value-of-${name}`,
    flowsFor: async () => ({ targets: {}, flows: {} }),
  });
  return { play: (a) => h.evidence_replay({ session_id: "s1", ...a }).then((r) => r.content[0].text), fetched };
}

test("a goto to the case's own app plays on the app the session is on; others stay as they are", () => {
  assert.equal(relative({ kind: "goto", url: "http://staging:3000/cart?x=1#top" }, "http://staging:3000").url, "/cart?x=1#top");
  assert.equal(relative({ kind: "goto", url: "https://pay.example.com/" }, "http://staging:3000").url, "https://pay.example.com/");
  assert.deepEqual(relative({ kind: "click", target: "#a" }, "http://staging:3000"), { kind: "click", target: "#a" });
});

test("a check is credited to the task's case only when one is named", () => {
  assert.equal(asCase({ kind: "verify", case: "Price" }, "TC-3").case, "TC-3");
  assert.equal(asCase({ kind: "verify", case: "Price" }, "").case, "Price");
  assert.equal(asCase({ kind: "click", target: "#a" }, "TC-3").case, undefined);
});

test("the steps to play keep the case's numbers, from where the tester resumes", () => {
  assert.deepEqual(stepsToPlay(LIBRARY_TAKE, 4, "EV-1").map((p) => p.n), [4, 5]);
  assert.throws(() => stepsToPlay(LIBRARY_TAKE, 6, "EV-1"), /5/);
  assert.throws(() => stepsToPlay({ steps: [] }, 1, "EV-1"), /EV-1/);
});

test("a replay stops at the first step that throws and keeps the ones before", async () => {
  const planned = [1, 2, 3].map((n) => ({ n, step: { kind: "click", label: `s${n}` } }));
  const out = await playUntilFailure(planned, {
    play: async (step) => { if (step.label === "s2") throw new Error("gone\nstack"); },
    here: () => "http://x/",
  });
  assert.deepEqual(out.played, [1]);
  assert.equal(out.failed.n, 2);
  assert.equal(out.failed.error, "gone");
});

test("retouches are counted per case and take, and refused past the limit", () => {
  const take = {};
  assert.equal(countRetouch(take, "EV-1", 1), 0);
  for (let i = 1; i <= MAX_RETOUCHES; i++) assert.equal(countRetouch(take, "EV-1", 3), i);
  assert.throws(() => countRetouch(take, "EV-1", 3), /EV-1/);
  assert.equal(countRetouch(take, "EV-2", 3), 1);
  assert.equal(countRetouch({}, "EV-1", 3), 1);
});

test("a case the task does not change plays whole into the take, secrets by name", async () => {
  const s = fakeSession();
  const { play, fetched } = handler(s);
  const text = await play({ case: "EV-84", as_case: "TC-2" });
  assert.deepEqual(fetched, ["EV-84"]);
  assert.equal(s.kept.length, 5);
  assert.equal(s.kept[0].url, "/login");
  assert.equal(s.kept[4].case, "TC-2");
  assert.deepEqual(s.secrets, [["BUYER_EMAIL", "value-of-BUYER_EMAIL"]]);
  assert.match(text, /5 of 5/);
});

test("a renamed button stops the replay there, shows the page now and how to resume", async () => {
  const s = fakeSession({ failAt: "Sign in" });
  const { play } = handler(s);
  const text = await play({ case: "EV-84" });
  assert.equal(s.kept.length, 2);
  assert.match(text, /Step 3 of 5 of EV-84 failed: Sign in/);
  assert.match(text, /\[1\] <button> "Log in"/);
  assert.match(text, /4\. Open the pliers/);
  assert.match(text, /evidence_replay\(case: EV-84, from: 4\)/);
  assert.match(text, /0 of 3/);

  s.url = "http://preview:3000/catalog";
  const resumed = await play({ case: "EV-84", from: 4 });
  assert.equal(s.kept.length, 4);
  assert.match(resumed, /up to 5 of 5/);
});

test("a check that fails stops the replay and names the take entry to drop", async () => {
  const s = fakeSession({ observed: "$9.100" });
  const { play } = handler(s);
  const text = await play({ case: "EV-84" });
  assert.match(text, /check at step 5 of 5 of EV-84 failed/);
  assert.match(text, /Observed: \$9\.100/);
  assert.match(text, /evidence_drop_step\(6\)/);
});

test("until stops once the page is the one asked for, leaving the rest unplayed", async () => {
  const s = fakeSession();
  const { play } = handler(s);
  const text = await play({ case: "EV-84", until: "/products/:id" });
  assert.equal(s.kept.length, 4);
  assert.match(text, /reached \/products\/201 at step 4 of 5/);
  assert.match(text, /Steps 5 to 5 were not played/);
});

test("without a take in progress there is nothing to play into", async () => {
  const s = fakeSession();
  s.take = null;
  await assert.rejects(handler(s).play({ case: "EV-84" }));
});
