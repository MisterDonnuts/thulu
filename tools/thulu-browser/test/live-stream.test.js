import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, describe, test } from "node:test";

import { chromiumMissing } from "./chromium.js";
import { call, connect, openLive, sessionIdOf, startServer, startSite } from "./live-helpers.js";

async function missing() {
  const reason = await chromiumMissing();
  if (reason) return reason;
  try { execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore" }); } catch { return "ffmpeg is not installed"; }
  return false;
}
const skip = await missing();
const KEY = "oct_live_owner";
const SECRET = "tok-very-secret-123"; // gitleaks:allow -- invented; the test checks it never reaches the stream
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("GET /live with a real browser", { skip }, () => {
  let srv;
  let site;
  let client;
  let live;
  let id;
  before(async () => {
    site = await startSite();
    srv = await startServer({ LIVE_MAX_FPS: "4" });
    client = await connect(srv.base, KEY);
  });
  after(async () => {
    live?.close();
    await client?.close();
    srv?.child.kill("SIGKILL");
    site?.close();
  });

  test("before any session the stream waits, then attaches when the key opens one", async () => {
    live = await openLive(srv.base, KEY);
    assert.equal(live.status, 200);
    assert.ok(live.comments.includes("connected") || (await live.waitFor((e) => e.event === "hello")));
    const hello = await live.waitFor((e) => e.event === "hello");
    assert.equal(hello.data.version, "2.4.0");
    assert.deepEqual((await live.waitFor((e) => e.event === "session")).data, { state: "waiting" });
    id = sessionIdOf(await call(client, "browser_new_session", { viewport_width: 640, viewport_height: 400 }));
    const attached = await live.waitFor((e) => e.event === "session" && e.data.state === "attached");
    assert.equal(attached.data.session_id, id);
    assert.deepEqual(attached.data.viewport, { width: 640, height: 400 });
    const snap = await live.waitFor((e) => e.event === "snapshot");
    assert.equal(snap.data.take, null);
  });

  test("navigating and clicking produce nav, activity and frames, at most LIVE_MAX_FPS + 1 a second", async () => {
    await call(client, "browser_navigate", { session_id: id, url: `${site.origin}/`, wait_until: "load" });
    const nav = await live.waitFor((e) => e.event === "nav" && e.data.url.startsWith(site.origin));
    assert.equal(nav.data.title, "Home");
    await live.waitFor((e) => e.event === "activity" && e.data.tool === "browser_navigate" && e.data.state === "start");
    await live.waitFor((e) => e.event === "activity" && e.data.tool === "browser_navigate" && e.data.state === "done");
    await call(client, "browser_click", { session_id: id, selector: "#burst" });
    const click = await live.waitFor((e) => e.event === "activity" && e.data.tool === "browser_click" && e.data.state === "start");
    assert.ok(click.data.box && click.data.box.width > 0, "outside a take the click carries its target's box");
    await sleep(1500);
    const frames = live.events.filter((e) => e.event === "frame");
    assert.ok(frames.length > 0, "frames arrive");
    assert.match(frames[0].data, /^[A-Za-z0-9+/=]+$/);
    for (const f of frames) {
      const inWindow = frames.filter((g) => g.at >= f.at && g.at < f.at + 1000).length;
      assert.ok(inWindow <= 5, `${inWindow} frames in one second`);
    }
  });

  test("inside a take: step_start with a box, step, check; a secret goes out by name only; a drop strikes a step", async () => {
    await call(client, "evidence_start", { session_id: id, title: "Guardar ajustes", base_url: site.origin });
    await live.waitFor((e) => e.event === "take" && e.data.state === "started");
    const first = await live.waitFor((e) => e.event === "step" && e.data.kind === "goto");
    assert.equal(first.data.index, 1);
    await call(client, "browser_navigate", { session_id: id, url: `${site.origin}/settings`, label: "Abrir Ajustes" });
    await live.waitFor((e) => e.event === "step" && e.data.label === "Abrir Ajustes");
    await call(client, "browser_type", { session_id: id, selector: "#pw", text: SECRET, secret: "QA_TOKEN", label: "Escribir el token" });
    const typed = await live.waitFor((e) => e.event === "step" && e.data.kind === "fill");
    assert.equal(typed.data.secret, "QA_TOKEN");
    assert.equal(typed.data.value, undefined);
    await call(client, "browser_click", { session_id: id, selector: "#save", label: "Guardar" });
    const start = await live.waitFor((e) => e.event === "step_start" && e.data.label === "Guardar");
    assert.ok(start.data.box && start.data.box.width > 0);
    assert.equal(start.data.in_take, true);
    const saved = await live.waitFor((e) => e.event === "step" && e.data.label === "Guardar");
    await call(client, "evidence_verify", { session_id: id, case: "Se guarda", expected: "Guardado", check: "text",
      target: "#msg", label: "Dice Guardado" });
    const check = await live.waitFor((e) => e.event === "check");
    assert.equal(check.data.pass, true);
    assert.equal(check.data.step, saved.data.index, "the check hangs from the last action");
    await call(client, "evidence_drop_step", { session_id: id, index: typed.data.index, reason: "no hacía falta" });
    const dropped = await live.waitFor((e) => e.event === "step_dropped");
    assert.equal(dropped.data.index, typed.data.index);
    assert.equal(JSON.stringify(live.events.filter((e) => e.event !== "frame")).includes(SECRET), false,
      "the secret's value never reaches the stream");

    const again = await openLive(srv.base, KEY);
    const snap = await again.waitFor((e) => e.event === "snapshot");
    assert.equal(snap.data.take.title, "Guardar ajustes");
    assert.deepEqual(snap.data.take.steps.map((s) => [s.label, s.dropped]),
      [[first.data.label, false], ["Abrir Ajustes", false], ["Escribir el token", true], ["Guardar", false]]);
    assert.equal(snap.data.take.checks.length, 1);
    again.close();

    const finished = await call(client, "evidence_finish", { session_id: id });
    assert.match(finished, /PATCH \/preferences/);
    await live.waitFor((e) => e.event === "take" && e.data.state === "finished");
    const takeId = /take_id: (\S+)/.exec(finished)[1];
    const take = JSON.parse(await call(client, "evidence_get_take", { take_id: takeId }));
    assert.equal(take.steps.some((s) => s.secret === "QA_TOKEN"), false, "the dropped step is not in the take");
    assert.equal(take.steps.filter((s) => s.kind === "verify").length, 1);
  });

  test("the screencast stops when the last viewer leaves, and closing the session tells the stream", async () => {
    const health = async () => (await fetch(`${srv.base}/health`)).json();
    assert.ok((await health()).screencasts >= 1);
    await call(client, "browser_close_session", { session_id: id });
    await live.waitFor((e) => e.event === "session" && e.data.state === "closed");
    live.close();
    await sleep(300);
    const h = await health();
    assert.equal(h.screencasts, 0);
    assert.equal(h.live, 0);
  });
});

describe("GET /live while the agent replays a take", { skip }, () => {
  test("the stream shows the replay and then the agent's browser again", async () => {
    const site = await startSite();
    const srv = await startServer({ LIVE_MAX_FPS: "4" });
    const client = await connect(srv.base, KEY);
    const id = sessionIdOf(await call(client, "browser_new_session", { viewport_width: 640, viewport_height: 400 }));
    const live = await openLive(srv.base, KEY);
    const other = await openLive(srv.base, "oct_someone_else");
    try {
      await live.waitFor((e) => e.event === "session" && e.data.session_id === id);
      await call(client, "evidence_render", { take: { version: 1, title: "Settings", base_url: site.origin,
        viewport: { width: 640, height: 400 }, steps: [{ kind: "goto", url: "/", label: "Open home" },
          { kind: "click", target: "#go", label: "Open settings" }] } });
      const started = await live.waitFor((e) => e.event === "film" && e.data.state === "started");
      assert.equal(started.data.total, 2);
      const step = await live.waitFor((e) => e.event === "film_step" && e.data.index === 2);
      assert.equal(step.data.label, "Open settings");
      const at = live.events.indexOf(started);
      assert.ok(live.events.slice(at).some((e) => e.event === "frame"));
      await live.waitFor((e) => e.event === "session" && e.data.session_id === id && live.events.indexOf(e) > at);
      assert.deepEqual(other.events.filter((e) => ["film", "frame"].includes(e.event)), []);
    } finally {
      live.close();
      other.close();
      await client.close();
      srv.child.kill("SIGKILL");
      site.close();
    }
  });
});
