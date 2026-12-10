import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FrameCapture } from "../evidence/capture.js";
import { hubFor } from "../lib/screencast-hub.js";

function fakePage() {
  const page = {
    starts: [],
    stops: 0,
    onFrame: null,
    viewportSize: () => ({ width: 1440, height: 900 }),
    screencast: {
      async start(opts) { page.starts.push({ size: opts.size, quality: opts.quality }); page.onFrame = opts.onFrame; },
      async stop() { page.stops += 1; page.onFrame = null; },
    },
    send(data = Buffer.from("jpg")) { page.onFrame?.({ data, timestamp: Date.now() }); },
  };
  return page;
}

test("the first subscriber starts the screencast, the second shares it, the last stops it", async () => {
  const page = fakePage();
  const hub = hubFor(page);
  assert.equal(hubFor(page), hub);
  const a = [];
  const b = [];
  const offA = await hub.subscribe({ quality: 60, maxWidth: 1024, onFrame: (f) => a.push(f) });
  assert.equal(page.starts.length, 1);
  assert.deepEqual(page.starts[0], { size: { width: 1024, height: 640 }, quality: 60 });
  const offB = await hub.subscribe({ quality: 60, maxWidth: 800, onFrame: (f) => b.push(f) });
  assert.equal(page.starts.length, 1, "a less demanding subscriber shares the running screencast");
  page.send();
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.ok(hub.latest, "the hub keeps the last frame");
  await offA();
  assert.equal(page.starts.length, 2, "the remaining subscriber's smaller frames save bandwidth");
  assert.deepEqual(page.starts[1].size, { width: 800, height: 500 });
  await offB();
  assert.equal(page.stops, 2);
  assert.equal(page.onFrame, null);
  await offB();
  assert.equal(page.stops, 2, "unsubscribing twice does nothing");
});

test("a more demanding subscriber restarts the screencast once with its settings", async () => {
  const page = fakePage();
  const hub = hubFor(page);
  const off = await hub.subscribe({ quality: 60, maxWidth: 1024, onFrame: () => {} });
  const offHi = await hub.subscribe({ quality: 88, maxWidth: null, onFrame: () => {} });
  assert.equal(page.starts.length, 2);
  assert.equal(page.stops, 1);
  assert.deepEqual(page.starts[1], { size: { width: 1440, height: 900 }, quality: 88 });
  await offHi();
  assert.equal(page.starts.length, 3, "back to the live settings once the take stops");
  assert.deepEqual(page.starts[2].quality, 60);
  await off();
  assert.equal(page.stops, 3);
});

test("a take's FrameCapture and a live viewer share one screencast", async () => {
  const page = fakePage();
  const dir = await mkdtemp(path.join(os.tmpdir(), "hub-"));
  try {
    const live = [];
    const offLive = await hubFor(page).subscribe({ quality: 60, maxWidth: 1024, onFrame: (f) => live.push(f) });
    const capture = new FrameCapture(page, dir);
    await capture.start();
    assert.equal(page.starts.length, 2, "the take asks for full size: one restart");
    page.send();
    assert.equal(live.length, 1, "the viewer gets the take's frames");
    await capture.stop();
    assert.equal(hubFor(page).subscribers, 1);
    await offLive();
    assert.equal(hubFor(page).subscribers, 0);
    assert.equal(page.onFrame, null, "nobody left: no screencast");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
