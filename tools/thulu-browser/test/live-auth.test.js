import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { FrameGate } from "../lib/live-bus.js";
import { admitLive } from "../lib/session-auth.js";
import { chromiumMissing } from "./chromium.js";
import { call, connect, openLive, sessionIdOf, startServer } from "./live-helpers.js";

describe("admitLive", () => {
  test("a catalog-only server refuses with 403", () => {
    const r = admitLive({ key: "oct_a", catalogOnly: true });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
  });
  test("no key is 401", () => {
    assert.equal(admitLive({ key: "" }).status, 401);
  });
  test("a per-run server takes only its key", () => {
    assert.equal(admitLive({ key: "oct_b", requiredKey: "oct_a" }).status, 401);
    assert.deepEqual(admitLive({ key: "oct_a", requiredKey: "oct_a" }), { ok: true, key: "oct_a" });
  });
  test("past the viewer limit it is 429", () => {
    assert.equal(admitLive({ key: "oct_a", open: 4, maxViewers: 4 }).status, 429);
    assert.equal(admitLive({ key: "oct_a", open: 3, maxViewers: 4 }).ok, true);
  });
});

describe("FrameGate", () => {
  test("sends at most fps frames and never loses the last frame of a burst", async () => {
    const sent = [];
    const gate = new FrameGate(4, (f) => sent.push({ f, at: Date.now() }));
    for (let i = 0; i < 20; i++) {
      gate.push(i);
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 400));
    const gaps = sent.slice(1).map((s, i) => s.at - sent[i].at);
    assert.ok(gaps.length > 0 && gaps.every((g) => g >= 245), `gaps in ms: ${gaps}`);
    assert.equal(sent.at(-1).f, 19, "the last frame arrives");
    gate.stop();
  });
});

const noBrowser = await chromiumMissing();

describe("GET /live on a shared server", { skip: noBrowser }, () => {
  let srv;
  before(async () => { srv = await startServer({ LIVE_MAX_VIEWERS: "4" }); });
  after(() => srv?.child.kill("SIGKILL"));

  test("without a key 401, and the fifth stream of a key 429", async () => {
    assert.equal((await openLive(srv.base, "")).status, 401);
    const open = [];
    for (let i = 0; i < 4; i++) {
      const l = await openLive(srv.base, "oct_many");
      assert.equal(l.status, 200);
      assert.match(l.res.headers.get("content-type"), /text\/event-stream/);
      assert.equal(l.res.headers.get("cache-control"), "no-cache, no-transform");
      assert.equal(l.res.headers.get("x-accel-buffering"), "no");
      open.push(l);
    }
    const fifth = await openLive(srv.base, "oct_many");
    assert.equal(fifth.status, 429);
    open.pop().close();
    await new Promise((r) => setTimeout(r, 200));
    const again = await openLive(srv.base, "oct_many");
    assert.equal(again.status, 200, "a closed stream frees its place");
    again.close();
    for (const l of open) l.close();
  });

  test("a stream never attaches to another key's session", async () => {
    const a = await connect(srv.base, "oct_owner");
    const text = await call(a, "browser_new_session", { viewport_width: 400, viewport_height: 300 });
    const id = sessionIdOf(text);
    const other = await openLive(srv.base, "oct_stranger", `session=${id}`);
    const hello = await other.waitFor((e) => e.event === "session");
    assert.deepEqual(hello.data, { state: "waiting" });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(other.events.some((e) => e.event === "frame" || e.event === "snapshot"), false);
    other.close();
    await call(a, "browser_close_session", { session_id: id });
    await a.close();
  });
});

describe("what the person does on the browser they watch", { skip: noBrowser }, () => {
  let srv;
  before(async () => { srv = await startServer({}); });
  after(() => srv?.child.kill("SIGKILL"));
  const post = async (act, key, body) => {
    const r = await fetch(`${srv.base}/live/${act}`, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "X-API-Key": key } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };

  test("only the browser of the key is touched, and an answer nobody waits for is refused", async () => {
    assert.equal((await post("point", "", { x: 1, y: 1 })).status, 401);
    assert.equal((await post("point", "oct_hand", { x: 1, y: 1 })).status, 409, "no browser yet");
    const a = await connect(srv.base, "oct_hand");
    const id = sessionIdOf(await call(a, "browser_new_session", { viewport_width: 400, viewport_height: 300 }));
    assert.deepEqual(await post("point", "oct_hand", { x: 10, y: 10 }), { status: 200, body: { element: null } });
    assert.equal((await post("point", "oct_hand", { x: "a" })).status, 400);
    assert.equal((await post("answer", "oct_hand", { pick: "e1" })).status, 409);
    assert.equal((await post("point", "oct_other", { x: 10, y: 10 })).status, 409);
    await call(a, "browser_close_session", { session_id: id });
    await a.close();
  });
});

describe("GET /live on a catalog-only server", () => {
  let srv;
  before(async () => { srv = await startServer({ MCP_CATALOG_ONLY: "1" }); });
  after(() => srv?.child.kill("SIGKILL"));

  test("answers 403", async () => {
    assert.equal((await openLive(srv.base, "oct_a")).status, 403);
  });
});
