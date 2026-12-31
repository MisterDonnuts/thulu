import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { after, before, test } from "node:test";

import { chromiumMissing } from "./chromium.js";

const skip = await chromiumMissing();

const pages = {
  "/": `<!doctype html><html lang="en"><title>Perf</title><link rel="icon" href="data:,">
<body style="font:16px sans-serif;margin:0">
  <h1>Orders</h1>
  <img src="/big.svg" width="900" height="500" alt="Hero">
  <button id="slow" onclick="setTimeout(() => { document.querySelector('#out').textContent = 'saved' }, 300)">Save</button>
  <button id="inert">Nothing</button>
  <button id="fetch" onclick="fetch('/api/slow').then(r => r.text()).then(t => { document.querySelector('#out').textContent = t })">Load</button>
  <button id="shift" onclick="setTimeout(() => { const d = document.createElement('div'); d.style.height = '300px'; document.body.prepend(d) }, 50)">Shift</button>
  <button id="toast" onclick="setTimeout(() => { document.querySelector('#out').textContent = 'added'; const bar = document.querySelector('#bar'); const t0 = Date.now(); const tick = () => { bar.style.width = (100 - (Date.now() - t0) / 50) + '%'; if (Date.now() - t0 < 5000) requestAnimationFrame(tick); }; tick(); }, 200)">Toast</button>
  <button id="hang" onclick="fetch('/api/hang?n=' + Math.random())">Hang</button>
  <button id="listen" onclick="const a = new Audio(); a.preload = 'auto'; a.src = '/stream.mp3'; a.load(); document.querySelector('#out').textContent = 'listening'">Listen</button>
  <div id="bar" style="height:4px;background:#333"></div>
  <p id="out"></p>
  <script>
    const ws = new WebSocket('ws://' + location.host + '/ws');
  </script>
</body></html>`,
};

function serve() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      if (req.url === "/big.svg") {
        res.setHeader("content-type", "image/svg+xml");
        return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"><rect width="900" height="500" fill="#4a7"/></svg>`);
      }
      if (req.url === "/api/slow") return setTimeout(() => res.end("loaded"), 400);
      if (req.url === "/pixel.gif") return;
      if (req.url.startsWith("/api/hang")) return;
      if (req.url === "/stream.mp3") {
        res.setHeader("content-type", "audio/mpeg");
        res.write(Buffer.alloc(4096));
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end(pages[req.url] ?? pages["/"]);
    });
    s.on("upgrade", (req, socket) => {
      sockets.add(socket);
      const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on("error", () => {});
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
}
const sockets = new Set();

let app, base, browser, mod;

before(async () => {
  if (skip) return;
  app = await serve();
  base = `http://127.0.0.1:${app.address().port}`;
  mod = { ...(await import("../lib/perf.js")), ...(await import("../lib/throttle.js")), ...(await import("../lib/browser.js")) };
  browser = await mod.getBrowser();
});

after(async () => {
  if (skip) return;
  await mod.closeBrowser();
  for (const s of sockets) s.destroy();
  app.close();
});

async function open(profile = {}) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await mod.applyThrottle(page, profile);
  const perf = mod.perfFor(page);
  await perf.ready;
  return { context, page, perf };
}

test("a navigation reports TTFB, FCP and LCP, and a response time", { skip }, async () => {
  const { context, page, perf } = await open();
  const { perf: nav } = await perf.measure(() => page.goto(base, { waitUntil: "load" }));
  assert.equal(typeof nav.response_ms, "number");
  assert.equal(nav.dead, false);
  const v = await perf.settledSnapshot();
  assert.equal(typeof v.ttfb, "number");
  assert.ok(v.fcp > 0, "FCP");
  assert.ok(v.lcp > 0, "the hero image is the LCP");
  assert.equal(v.cls, 0, "nothing shifted yet");
  assert.equal(v.inp, null, "no interaction, no INP");
  await context.close();
});

test("a toast's countdown bar is an animation, not the page still answering", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  const t0 = Date.now();
  const { perf: toast } = await perf.measure(() => page.click("#toast"));
  assert.ok(Date.now() - t0 < 3000, `held by the bar: ${Date.now() - t0} ms`);
  assert.ok(toast.response_ms >= 190 && toast.response_ms < 1500, `response ${toast.response_ms}`);
  assert.equal(toast.capped, undefined);
  await context.close();
});

test("quiet waits for the page's own requests and not for a pixel that never answers", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  await page.evaluate(() => { const i = new Image(); i.src = "/pixel.gif"; document.body.append(i); });
  await page.click("#fetch");
  const t0 = Date.now();
  await perf.quiet(5000);
  assert.equal(await page.textContent("#out"), "loaded", "it did not wait for the fetch");
  assert.ok(Date.now() - t0 < 3000, `held by the pixel: ${Date.now() - t0} ms`);
  await context.close();
});

test("a call that hangs holds a wait for STALL_MS once, and later calls to it not at all", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  await perf.quiet(5000);
  perf.takeStalled();
  await page.click("#hang");
  let t0 = Date.now();
  await perf.quiet(8000);
  const first = Date.now() - t0;
  assert.ok(first >= mod.STALL_MS - 200 && first < mod.STALL_MS + 1500, `first wait ${first} ms`);
  assert.deepEqual(perf.takeStalled(), [`${base}/api/hang`]);
  t0 = Date.now();
  const { perf: again } = await perf.measure(() => page.click("#hang"));
  await perf.quiet(8000);
  assert.ok(Date.now() - t0 < 1500, `the same address held it again: ${Date.now() - t0} ms`);
  assert.equal(again.capped, undefined);
  assert.equal(again.requests, 1, "still counted as a request the click made");
  assert.deepEqual(perf.takeStalled(), [], "each address is told once");
  await context.close();
});

test("audio streaming while it plays is not the page still answering", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  const t0 = Date.now();
  const { perf: m } = await perf.measure(() => page.click("#listen"));
  await perf.quiet(8000);
  assert.ok(Date.now() - t0 < 2500, `held by the stream: ${Date.now() - t0} ms`);
  assert.equal(m.capped, undefined);
  await context.close();
});

test("a button that answers after 300 ms has a response of at least 300 ms; an inert one is dead", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  const { perf: slow } = await perf.measure(() => page.click("#slow"));
  assert.ok(slow.response_ms >= 290, `response ${slow.response_ms}`);
  assert.equal(slow.dead, false);
  const { perf: inert } = await perf.measure(() => page.click("#inert"));
  assert.equal(inert.dead, true);
  assert.equal(inert.response_ms, null);
  const v = await perf.snapshot();
  assert.equal(typeof v.inp, "number", "clicks give an INP, even if only as the lower bound");
  await context.close();
});

test("a fetch counts as part of the response, and the open websocket does not hang the settle", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  const started = Date.now();
  const { perf: m } = await perf.measure(() => page.click("#fetch"));
  assert.ok(m.response_ms >= 380, `response ${m.response_ms}`);
  assert.equal(m.requests, 1);
  assert.notEqual(m.capped, true);
  assert.ok(Date.now() - started < 4_000);
  await context.close();
});

test("a layout shift shows in CLS, while the evidence overlays do not count as the page responding", { skip }, async () => {
  const { context, page, perf } = await open();
  await page.goto(base);
  const overlay = await perf.measure(() => page.evaluate(() => {
    const el = document.createElement("octopus-cinema");
    document.documentElement.append(el);
    el.setAttribute("data-x", "1");
  }));
  assert.equal(overlay.perf.dead, true, "an overlay alone is not a response");
  assert.equal((await perf.snapshot()).cls, 0);
  await perf.measure(() => page.evaluate(() => {
    const d = document.createElement("div");
    d.style.height = "300px";
    document.body.prepend(d);
  }));
  assert.ok((await perf.snapshot()).cls > 0);
  await context.close();
});

test("slow-4g slows the navigation and every request after it", { skip }, async () => {
  const fast = await open();
  await fast.page.goto(base);
  const { perf: quick } = await fast.perf.measure(() => fast.page.click("#fetch"));
  await fast.context.close();

  const { context, page, perf } = await open({ network: "slow-4g", cpu_throttle: 2 });
  const { perf: nav } = await perf.measure(() => page.goto(base, { waitUntil: "load" }));
  assert.ok(nav.response_ms >= 550, `navigation ${nav.response_ms}`);
  const { perf: slow } = await perf.measure(() => page.click("#fetch"));
  assert.ok(slow.response_ms >= 560 && slow.response_ms > quick.response_ms, `fetch ${slow.response_ms} vs ${quick.response_ms}`);
  await context.close();
});

test("metric values format per locale and rate against web.dev's thresholds", async () => {
  const { formatMetric, describeVitals, metricValue } = await import("../lib/perf.js");
  const { withLocale } = await import("../i18n.js");
  assert.equal(withLocale("en", () => formatMetric("lcp", 3_240)), "3.2 s");
  assert.equal(withLocale("es", () => formatMetric("lcp", 3_240)), "3,2 s");
  assert.equal(withLocale("en", () => formatMetric("response", 420)), "420 ms");
  assert.equal(withLocale("en", () => formatMetric("cls", 0.0421)), "0.042");
  assert.equal(withLocale("en", () => formatMetric("inp", null)), "(no data)");
  assert.equal(withLocale("en", () => describeVitals({ lcp: 4_500, cls: 0.05, inp: 16, inp_bound: true })),
    "LCP 4.5 s (poor) · CLS 0.05 (good) · INP under 16 ms (good)");
  assert.deepEqual(metricValue("response", { action: { response_ms: 300 } }), { value: 300 });
  assert.deepEqual(metricValue("inp", { vitals: { inp: 16, inp_bound: true } }), { value: 16, bound: true });
  assert.deepEqual(metricValue("lcp", { vitals: { lcp: null } }), { value: null });
});
